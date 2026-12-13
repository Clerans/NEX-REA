import assert from "node:assert/strict";
import { chromium } from "playwright";

const BASE_URL = process.env.PROD_SMOKE_URL ?? "http://localhost:8088";

async function main() {
  // 1. Verify Nginx SPA fallback & hardened response headers
  const rootRes = await fetch(`${BASE_URL}/`);
  assert.equal(rootRes.status, 200);
  assert.equal(rootRes.headers.get("x-frame-options"), "DENY");
  assert.equal(rootRes.headers.get("x-content-type-options"), "nosniff");
  assert.ok(rootRes.headers.get("content-security-policy")?.includes("default-src 'self'"));

  const spaRouteRes = await fetch(`${BASE_URL}/projects/some-spa-route`);
  assert.equal(spaRouteRes.status, 200);
  const spaHtml = await spaRouteRes.text();
  assert.ok(spaHtml.includes('<div id="root">'));

  // 2. Verify /api/v1/health/{live,worker,ready} through Nginx reverse proxy
  const liveRes = await fetch(`${BASE_URL}/api/v1/health/live`);
  assert.equal(liveRes.status, 200);
  const workerRes = await fetch(`${BASE_URL}/api/v1/health/worker`);
  assert.equal(workerRes.status, 200);
  const readyRes = await fetch(`${BASE_URL}/api/v1/health/ready`);
  assert.equal(readyRes.status, 200);
  assert.equal(readyRes.headers.get("x-accel-buffering"), "no");

  const readyJson = (await readyRes.json()) as {
    status: string;
    checks: Record<string, { status: string }>;
  };
  assert.equal(readyJson.status, "ok");
  assert.equal(readyJson.checks.postgres?.status, "up");
  assert.equal(readyJson.checks.redis?.status, "up");
  assert.equal(readyJson.checks.worker?.status, "up");

  // 3. Browser E2E through Nginx: registration, cookie persistence, production SSRF policy, API proxy, worker doc pipeline
  const browser = await chromium.launch({ headless: true });
  try {
    const context = await browser.newContext({ viewport: { width: 1360, height: 860 } });
    const page = await context.newPage();

    const email = `prod-smoke-${Date.now()}@nexvision.test`;
    await page.goto(`${BASE_URL}/register`, { waitUntil: "networkidle" });
    await page.getByLabel(/Full name/i).fill("Prod Smoke Architect");
    await page.getByLabel(/Work or personal email/i).fill(email);
    await page.getByLabel(/Password/i).fill("ProdSmokePassword!123");
    await page.getByRole("button", { name: /Create account/i }).click();
    await page.waitForURL(`${BASE_URL}/`, { timeout: 15_000 });
    await page.getByText(/How can NEXVISION AI help today\?/i).waitFor();

    // Verify cookie restoration on page reload
    await page.reload({ waitUntil: "networkidle" });
    await page.getByText("Prod Smoke Architect", { exact: true }).waitFor();

    // Verify Nginx -> API proxy forwards 503 cleanly when no provider credential is configured, keeping X-Accel-Buffering: no
    const noProviderPromise = page.waitForResponse(
      (res) => res.url().includes("/messages") && res.request().method() === "POST",
    );
    await page.getByLabel("Message prompt").fill("Hello production container smoke test");
    await page.getByRole("button", { name: /Send message/i }).click();
    const noProviderRes = await noProviderPromise;
    assert.equal(noProviderRes.status(), 503);
    assert.equal(noProviderRes.headers()["x-accel-buffering"], "no");

    // Verify production SSRF enforcement blocks localhost provider endpoints when ALLOW_LOCAL_PROVIDER_URLS=false
    await page.getByRole("link", { name: "Model Hub", exact: true }).click();
    await page.waitForURL("**/models", { timeout: 10_000 });
    const ssrfPromise = page.waitForResponse(
      (res) => res.url().endsWith("/providers") && res.request().method() === "POST",
    );
    await page.getByPlaceholder("Production Key").fill("Blocked Local Key");
    await page.getByPlaceholder("sk-...").fill("sk-blocked-ssrf-test-1234");
    await page.getByPlaceholder("https://api.openai.com/v1").fill("http://127.0.0.1:11434/v1");
    await page.getByRole("button", { name: /Save Provider Credential/i }).click();
    const ssrfRes = await ssrfPromise;
    assert.equal(ssrfRes.status(), 400);

    // Verify Nginx -> API -> Shared Storage -> Worker container ingestion end-to-end
    await page.getByRole("link", { name: "Projects", exact: true }).click();
    await page.waitForURL("**/projects", { timeout: 10_000 });
    await page.getByRole("button", { name: /New Project/i }).click();
    await page.getByLabel(/Project Name/i).fill("Prod Smoke Docs");
    await page.getByRole("button", { name: /Create Project/i }).click();
    await page.waitForURL("**/projects/*", { timeout: 10_000 });

    await page.locator('input[type="file"]').setInputFiles({
      name: "prod-notes.md",
      mimeType: "text/markdown",
      buffer: Buffer.from(
        "# Production Worker Verification\n\nPgvector and BullMQ shared storage pipeline passed inside Docker.",
      ),
    });

    await page.getByText("prod-notes.md", { exact: true }).waitFor({ timeout: 15_000 });
    await page.getByText("COMPLETED", { exact: true }).first().waitFor({ timeout: 25_000 });

    await page.getByPlaceholder(/Search document chunks/i).fill("BullMQ shared storage");
    await page.getByRole("button", { name: /^Search$/i }).click();
    await page.getByText(/Chunk #1/i).first().waitFor({ timeout: 10_000 });

    console.log(
      "PROD_SMOKE_PASSED",
      JSON.stringify({
        readyStatus: readyJson.status,
        checks: readyJson.checks,
        xAccelBuffering: noProviderRes.headers()["x-accel-buffering"],
        prodSsrfBlockedStatus: ssrfRes.status(),
      }),
    );
  } finally {
    await browser.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
