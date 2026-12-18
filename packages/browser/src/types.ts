export interface BrowserResearchPolicy {
  readonly maxPages: number;
  readonly navigationTimeoutMs: number;
  readonly maxResponseBytes: number;
  readonly maxExcerptChars: number;
  readonly allowDownloads: boolean;
  readonly allowedHosts?: readonly string[];
  readonly testAllowLocalhost?: boolean;
}

export const DEFAULT_BROWSER_RESEARCH_POLICY: BrowserResearchPolicy = {
  maxPages: 5,
  navigationTimeoutMs: 15_000,
  maxResponseBytes: 2 * 1024 * 1024,
  maxExcerptChars: 4000,
  allowDownloads: false,
  testAllowLocalhost: false,
};

export interface ResearchSourceResult {
  readonly url: string;
  readonly title: string;
  readonly statusCode: number;
  readonly contentHash: string;
  readonly retrievedAt: string;
  readonly retrievalStatus: "SUCCEEDED" | "BLOCKED" | "FAILED";
  readonly excerpt: string;
  readonly untrustedWrappedContent: string;
  readonly errorMessage?: string;
}

export interface BrowserResearchReport {
  readonly query: string;
  readonly pagesVisited: number;
  readonly sources: readonly ResearchSourceResult[];
  readonly summaryMarkdown: string;
}
