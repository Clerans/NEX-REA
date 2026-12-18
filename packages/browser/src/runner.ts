import { createHash } from "node:crypto";
import { chromium } from "playwright";
import type { DnsResolver } from "@nexvision/shared";
import { validateBrowserResearchUrl, wrapUntrustedWebContent } from "./security.js";
import {
  DEFAULT_BROWSER_RESEARCH_POLICY,
  type BrowserResearchPolicy,
  type BrowserResearchReport,
  type ResearchSourceResult,
} from "./types.js";

export class BrowserResearchRunner {
  constructor(
    private readonly defaultPolicy: BrowserResearchPolicy = DEFAULT_BROWSER_RESEARCH_POLICY,
    private readonly dnsResolver?: DnsResolver,
  ) {}

  public async runResearch(params: {
    readonly query: string;
    readonly seedUrls: readonly string[];
    readonly followSameOriginLinks?: boolean;
    readonly policyOverrides?: Partial<BrowserResearchPolicy>;
    readonly signal?: AbortSignal;
  }): Promise<BrowserResearchReport> {
    const policy: BrowserResearchPolicy = { ...this.defaultPolicy, ...params.policyOverrides };
    const visited = new Set<string>();
    const queue: string[] = [...params.seedUrls].slice(0, policy.maxPages);
    const sources: ResearchSourceResult[] = [];

    const browser = await chromium.launch({
      headless: true,
      args: ["--no-sandbox", "--disable-dev-shm-usage"],
    });

    try {
      // Ephemeral isolated BrowserContext: zero shared cookies, zero persistent storage, downloads blocked.
      const context = await browser.newContext({
        acceptDownloads: policy.allowDownloads,
        javaScriptEnabled: true,
      });

      try {
        const page = await context.newPage();
        page.setDefaultTimeout(policy.navigationTimeoutMs);
        page.setDefaultNavigationTimeout(policy.navigationTimeoutMs);

        // Enforce SSRF/DNS check on EVERY request & redirect inside the browser context.
        await page.route("**/*", async (route) => {
          const reqUrl = route.request().url();
          if (reqUrl === "about:blank") {
            await route.continue();
            return;
          }
          try {
            await validateBrowserResearchUrl(reqUrl, policy, this.dnsResolver);
            await route.continue();
          } catch {
            await route.abort("blockedbyclient");
          }
        });

        while (queue.length > 0 && visited.size < policy.maxPages) {
          if (params.signal?.aborted) break;
          const targetUrl = queue.shift()!;
          if (visited.has(targetUrl)) continue;
          visited.add(targetUrl);

          try {
            const parsed = await validateBrowserResearchUrl(targetUrl, policy, this.dnsResolver);
            const response = await page.goto(parsed.toString(), {
              waitUntil: "domcontentloaded",
              timeout: policy.navigationTimeoutMs,
            });

            const statusCode = response?.status() ?? 0;
            const title = (await page.title()).trim() || parsed.hostname;
            const rawText = await page.locator("body").innerText().catch(() => "");
            const boundedText = rawText.trim().slice(0, policy.maxExcerptChars);
            const contentHash = createHash("sha256").update(boundedText).digest("hex");

            sources.push({
              url: page.url(),
              title,
              statusCode,
              contentHash,
              retrievedAt: new Date().toISOString(),
              retrievalStatus: statusCode >= 400 ? "FAILED" : "SUCCEEDED",
              excerpt: boundedText,
              untrustedWrappedContent: wrapUntrustedWebContent(page.url(), title, boundedText),
            });

            if (params.followSameOriginLinks && visited.size < policy.maxPages) {
              const hrefs = await page
                .locator("a[href]")
                .evaluateAll((els) => els.map((el) => el.getAttribute("href")).filter((h): h is string => Boolean(h)));

              for (const href of hrefs) {
                try {
                  const link = new URL(href, parsed.origin).toString();
                  if (link.startsWith(parsed.origin) && !visited.has(link) && !queue.includes(link) && visited.size + queue.length < policy.maxPages) {
                    queue.push(link);
                  }
                } catch {
                  // Ignore malformed relative hrefs
                }
              }
            }
          } catch (err) {
            sources.push({
              url: targetUrl,
              title: targetUrl,
              statusCode: 0,
              contentHash: "",
              retrievedAt: new Date().toISOString(),
              retrievalStatus: err instanceof Error && err.message.includes("SSRF") ? "BLOCKED" : "FAILED",
              excerpt: "",
              untrustedWrappedContent: "",
              errorMessage: err instanceof Error ? err.message : "Navigation failed",
            });
          }
        }
      } finally {
        await context.close();
      }
    } finally {
      await browser.close();
    }

    const succeeded = sources.filter((s) => s.retrievalStatus === "SUCCEEDED");
    const summaryLines = [
      `## Research Findings for: ${params.query}`,
      "",
      `Visited ${sources.length} source(s); ${succeeded.length} succeeded.`,
      "",
      ...succeeded.map(
        (s, idx) => `### [${idx + 1}] ${s.title}\n- Source: ${s.url}\n- Retrieved: ${s.retrievedAt}\n\n${s.excerpt.slice(0, 600)}`,
      ),
    ];

    return {
      query: params.query,
      pagesVisited: sources.length,
      sources,
      summaryMarkdown: summaryLines.join("\n"),
    };
  }
}
