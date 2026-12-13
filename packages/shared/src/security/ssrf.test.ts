import http from "node:http";
import type { AddressInfo } from "node:net";
import { describe, expect, it } from "vitest";
import {
  isBlockedIpAddress,
  safeFetchWithSsrf,
  validateExternalUrl,
  type DnsResolver,
} from "./ssrf.js";

describe("SSRF validation and safeFetchWithSsrf", () => {
  it("blocks private, loopback, metadata, CGNAT, and reserved IPv4/IPv6 ranges", () => {
    const blocked = [
      "127.0.0.1",
      "10.0.0.1",
      "172.16.5.4",
      "192.168.1.1",
      "169.254.169.254",
      "100.64.0.1",
      "0.0.0.0",
      "224.0.0.1",
      "::1",
      "::",
      "fe80::1",
      "fc00::1",
      "fd12:3456::1",
      "::ffff:127.0.0.1",
      "::ffff:169.254.169.254",
      "64:ff9b::10.0.0.1",
      "2001:db8::1",
    ];
    for (const ip of blocked) {
      expect(isBlockedIpAddress(ip, false)).toBe(true);
    }

    // Even when allowLoopback=true, cloud metadata MUST remain blocked.
    expect(isBlockedIpAddress("127.0.0.1", true)).toBe(false);
    expect(isBlockedIpAddress("::1", true)).toBe(false);
    expect(isBlockedIpAddress("169.254.169.254", true)).toBe(true);
    expect(isBlockedIpAddress("10.0.0.5", true)).toBe(true);
    expect(isBlockedIpAddress("8.8.8.8", false)).toBe(false);
    expect(isBlockedIpAddress("2606:4700:4700::1111", false)).toBe(false);
  });

  it("blocks non-https schemes, embedded credentials, and private DNS resolutions", async () => {
    const publicDns: DnsResolver = async () => [{ address: "93.184.216.34", family: 4 }];
    const privateDns: DnsResolver = async () => [{ address: "10.10.0.12", family: 4 }];
    const mixedDns: DnsResolver = async () => [
      { address: "93.184.216.34", family: 4 },
      { address: "169.254.169.254", family: 4 },
    ];

    expect((await validateExternalUrl("file:///etc/passwd", { dnsResolver: publicDns })).ok).toBe(false);
    expect((await validateExternalUrl("http://example.com", { dnsResolver: publicDns })).ok).toBe(false);
    expect((await validateExternalUrl("https://user:pass@example.com", { dnsResolver: publicDns })).ok).toBe(false);
    expect((await validateExternalUrl("https://evil.test", { dnsResolver: privateDns })).ok).toBe(false);
    expect((await validateExternalUrl("https://rebind.test", { dnsResolver: mixedDns })).ok).toBe(false);

    const valid = await validateExternalUrl("https://api.openai.com/v1", { dnsResolver: publicDns });
    expect(valid.ok).toBe(true);
  });

  it("pins resolved IP against DNS rebinding and revalidates redirects", async () => {
    const server = http.createServer((req, res) => {
      if (req.url === "/redirect-private") {
        res.writeHead(302, { Location: "http://169.254.169.254/latest/meta-data/" });
        res.end();
        return;
      }
      if (req.url === "/redirect-ok") {
        res.writeHead(302, { Location: "/ok" });
        res.end();
        return;
      }
      if (req.url === "/large") {
        res.writeHead(200, { "Content-Type": "text/plain" });
        res.end("x".repeat(4096));
        return;
      }
      if (req.url === "/slow") {
        setTimeout(() => {
          res.writeHead(200);
          res.end("too late");
        }, 400);
        return;
      }
      res.writeHead(200, { "Content-Type": "text/plain" });
      res.end("hello-pinned");
    });

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const port = (server.address() as AddressInfo).port;

    try {
      // Simulate DNS rebinding: resolver returns safe loopback once (with allowLocalhost)
      // and then flips to 10.0.0.1 if called again; pinned lookup prevents the second lookup!
      let calls = 0;
      const rebindingDns: DnsResolver = async () => {
        calls += 1;
        return calls === 1
          ? [{ address: "127.0.0.1", family: 4 }]
          : [{ address: "10.0.0.1", family: 4 }];
      };

      const okRes = await safeFetchWithSsrf(`http://ollama.local.test:${port}/ok`, {
        allowHttp: true,
        allowLocalhost: true,
        dnsResolver: rebindingDns,
      });
      expect(okRes.ok).toBe(true);
      if (okRes.ok) {
        expect(okRes.value.body.toString("utf8")).toBe("hello-pinned");
      }
      expect(calls).toBe(1);

      // Redirect to metadata IP must be blocked
      const redirBlocked = await safeFetchWithSsrf(`http://127.0.0.1:${port}/redirect-private`, {
        allowHttp: true,
        allowLocalhost: true,
      });
      expect(redirBlocked.ok).toBe(false);
      if (!redirBlocked.ok) {
        expect(redirBlocked.error.code).toBe("SSRF_BLOCKED");
      }

      // Redirect to safe path succeeds
      const redirOk = await safeFetchWithSsrf(`http://127.0.0.1:${port}/redirect-ok`, {
        allowHttp: true,
        allowLocalhost: true,
      });
      expect(redirOk.ok).toBe(true);

      // Response size limit enforced
      const tooBig = await safeFetchWithSsrf(`http://127.0.0.1:${port}/large`, {
        allowHttp: true,
        allowLocalhost: true,
        maxResponseBytes: 512,
      });
      expect(tooBig.ok).toBe(false);

      // Timeout enforced
      const timedOut = await safeFetchWithSsrf(`http://127.0.0.1:${port}/slow`, {
        allowHttp: true,
        allowLocalhost: true,
        timeoutMs: 80,
      });
      expect(timedOut.ok).toBe(false);
      if (!timedOut.ok) {
        expect(timedOut.error.code).toBe("PROVIDER_TIMEOUT");
      }
    } finally {
      await new Promise<void>((resolve, reject) => server.close((e) => (e ? reject(e) : resolve())));
    }
  });
});
