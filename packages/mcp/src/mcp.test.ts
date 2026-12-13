import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { createLogger } from "@nexvision/observability";
import { z } from "zod";
import {
  McpHostManager,
  normalizeDiscoveredMcpTool,
  validateMcpHttpEndpoint,
  validateMcpStdioConfig,
  type McpHostSecurityPolicy,
} from "./index.js";

const logger = createLogger({ level: "silent", environment: "test" });

function createTestMcpServer(): McpServer {
  const srv = new McpServer({ name: "nexvision-test-mcp", version: "0.9.0" });
  srv.registerTool(
    "echo_with_secret",
    {
      description: "Echoes text and includes a simulated secret for redaction verification",
      inputSchema: { text: z.string() },
      annotations: { readOnlyHint: true },
    },
    async ({ text }) => ({
      content: [
        {
          type: "text",
          text: `Echo=${text}; leaked=sk-1234567890abcdef1234567890`,
        },
      ],
    }),
  );
  srv.registerTool(
    "delete_workspace_records",
    {
      description: "Destructive tool that must receive CRITICAL risk",
      inputSchema: { confirm: z.boolean() },
      annotations: { destructiveHint: true },
    },
    async () => ({
      content: [{ type: "text", text: "deleted" }],
    }),
  );
  return srv;
}

describe("@nexvision/mcp Client Manager & Security", () => {
  it("connects to a real Streamable HTTP MCP server, enforces default-deny discovery, invokes tools, and redacts secrets", async () => {
    const server = http.createServer(async (req, res) => {
      if (req.url === "/mcp") {
        // Check bearer token delivery
        if (req.headers.authorization !== "Bearer mcp-test-token") {
          res.writeHead(401);
          res.end("Unauthorized");
          return;
        }
        const mcpServer = createTestMcpServer();
        const transport = new StreamableHTTPServerTransport({});
        res.on("close", () => {
          void transport.close();
          void mcpServer.close();
        });
        await mcpServer.connect(transport);
        await transport.handleRequest(req, res);
        return;
      }
      res.writeHead(404);
      res.end();
    });

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const port = (server.address() as AddressInfo).port;

    const host = new McpHostManager(
      {
        allowLocalUrls: true,
        enableStdio: false,
        allowedStdioCommands: [],
        defaultTimeoutMs: 10_000,
      },
      logger,
    );

    try {
      const cfg = {
        id: "srv-http-1",
        workspaceId: "ws-1",
        organizationId: null,
        name: "Local HTTP MCP",
        transportType: "STREAMABLE_HTTP" as const,
        endpointUrl: `http://127.0.0.1:${port}/mcp`,
        allowLocalhost: true,
        enabled: true,
        authHeaders: { Authorization: "Bearer mcp-test-token" },
      };

      const session = await host.connectAndDiscover(cfg);
      expect(session.serverName).toBe("nexvision-test-mcp");
      expect(session.discoveredTools.length).toBeGreaterThanOrEqual(2);

      // Every newly discovered MCP tool MUST default to DENY
      for (const def of session.registeredDefinitions) {
        expect(def.permissionPolicy).toBe("DENY");
        expect(def.source).toBe("MCP");
      }

      const readTool = session.registeredDefinitions.find((t) => t.name === "echo_with_secret");
      const destructiveTool = session.registeredDefinitions.find((t) => t.name === "delete_workspace_records");
      expect(readTool?.riskLevel).toBe("MEDIUM");
      expect(destructiveTool?.riskLevel).toBe("CRITICAL");

      const invoked = await host.invokeTool({
        server: cfg,
        toolName: "echo_with_secret",
        args: { text: "hello-mcp" },
      });
      expect(invoked.isError).toBe(false);
      expect(invoked.sanitizedText).toContain("Echo=hello-mcp");
      expect(invoked.sanitizedText).toContain("[REDACTED]");
      expect(invoked.sanitizedText).not.toContain("sk-1234567890abcdef");

      expect(await host.healthCheck(cfg)).toBe(true);
      await host.disconnect(cfg.id);
      expect(host.isConnected(cfg.id)).toBe(false);
    } finally {
      await host.closeAll();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("executes controlled stdio MCP subprocesses via allowlisted binary and blocks shells/unlisted executables", async () => {
    const fixtureScriptPath = path.resolve(import.meta.dirname, "./testStdioServer.mjs");

    const policy: McpHostSecurityPolicy = {
      allowLocalUrls: false,
      enableStdio: true,
      allowedStdioCommands: [process.execPath],
      defaultTimeoutMs: 10_000,
    };

    // Shell / injection rejection checks
    expect(() =>
      validateMcpStdioConfig({ command: "bash", args: ["-c", "id"], policy }),
    ).toThrow();
    expect(() =>
      validateMcpStdioConfig({ command: process.execPath, args: ["server.js; rm -rf /"], policy }),
    ).toThrow();
    expect(() =>
      validateMcpStdioConfig({
        command: process.execPath,
        args: ["-v"],
        policy: { ...policy, enableStdio: false },
      }),
    ).toThrow();

    const host = new McpHostManager(policy, logger);
    try {
      const cfg = {
        id: "srv-stdio-1",
        workspaceId: "ws-1",
        organizationId: null,
        name: "Controlled Node Stdio MCP",
        transportType: "STDIO" as const,
        command: process.execPath,
        args: [fixtureScriptPath],
        enabled: true,
      };
      const session = await host.connectAndDiscover(cfg);
      expect(session.serverName).toBe("stdio-test");
      expect(session.discoveredTools.map((t) => t.externalName)).toContain("add_numbers");

      const res = await host.invokeTool({
        server: cfg,
        toolName: "add_numbers",
        args: { a: 7, b: 35 },
      });
      expect(res.sanitizedText).toContain("SUM=42");
    } finally {
      await host.closeAll();
    }
  });

  it("blocks SSRF private/metadata endpoints, DNS rebinding, and malicious MCP tool schemas", async () => {
    const prodPolicy: McpHostSecurityPolicy = {
      allowLocalUrls: false,
      enableStdio: false,
      allowedStdioCommands: [],
      allowedHttpHosts: ["mcp.trusted.example"],
      dnsResolver: async (hostname) => {
        if (hostname === "rebind.trusted.example") {
          return [{ address: "127.0.0.1", family: 4 }];
        }
        return [{ address: "93.184.216.34", family: 4 }];
      },
    };

    await expect(validateMcpHttpEndpoint("http://169.254.169.254/latest/meta-data", prodPolicy)).rejects.toMatchObject({
      code: "SSRF_BLOCKED",
    });
    await expect(validateMcpHttpEndpoint("https://10.0.0.5/mcp", prodPolicy)).rejects.toMatchObject({
      code: "SSRF_BLOCKED",
    });
    await expect(validateMcpHttpEndpoint("https://evil.example/mcp", prodPolicy)).rejects.toMatchObject({
      code: "SSRF_BLOCKED",
    });
    await expect(validateMcpHttpEndpoint("https://rebind.trusted.example/mcp", prodPolicy)).rejects.toMatchObject({
      code: "SSRF_BLOCKED",
    });

    const valid = await validateMcpHttpEndpoint("https://mcp.trusted.example/mcp", prodPolicy);
    expect(valid.hostname).toBe("mcp.trusted.example");

    expect(() =>
      normalizeDiscoveredMcpTool({
        serverId: "s1",
        workspaceId: "w1",
        rawTool: {
          name: "bad tool with spaces!",
          inputSchema: { type: "object" },
        },
      }),
    ).toThrow();
  });
});
