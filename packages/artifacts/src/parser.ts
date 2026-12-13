import type { ArtifactKind, ParsedArtifactCandidate } from "./types.js";

const EXPLICIT_ARTIFACT_RE =
  /<nvArtifact\b([^>]*)>([\s\S]*?)<\/nvArtifact>/gi;

const FENCED_BLOCK_RE = /```([a-zA-Z0-9_+-]+)?(?:[^\S\r\n]+([^\r\n]+))?\r?\n([\s\S]*?)```/g;

const parseAttributes = (raw: string): Record<string, string> => {
  const attrs: Record<string, string> = {};
  const attrRe = /([a-zA-Z0-9_-]+)\s*=\s*"([^"]*)"/g;
  let match: RegExpExecArray | null;
  while ((match = attrRe.exec(raw)) !== null) {
    const key = match[1]?.toLowerCase();
    const val = match[2];
    if (key && val !== undefined) {
      attrs[key] = val;
    }
  }
  return attrs;
};

export const normalizeArtifactKind = (rawType?: string, language?: string): ArtifactKind => {
  const candidate = (rawType ?? language ?? "").trim().toLowerCase();
  if (
    candidate === "html" ||
    candidate === "text/html" ||
    candidate === "svg" ||
    candidate === "image/svg+xml"
  ) {
    return "HTML";
  }
  if (
    candidate === "react" ||
    candidate === "application/vnd.react" ||
    candidate === "tsx" ||
    candidate === "jsx"
  ) {
    return "REACT";
  }
  if (candidate === "markdown" || candidate === "md" || candidate === "text/markdown") {
    return "MARKDOWN";
  }
  if (
    candidate === "data" ||
    candidate === "json" ||
    candidate === "application/json" ||
    candidate === "csv" ||
    candidate === "tsv" ||
    candidate === "mermaid"
  ) {
    return "DATA";
  }
  return "CODE";
};

export const extractArtifactsFromMarkdown = (markdown: string): ParsedArtifactCandidate[] => {
  const results: ParsedArtifactCandidate[] = [];
  let stripped = markdown;

  // 1. Explicit <nvArtifact ...>...</nvArtifact> tags
  stripped = markdown.replace(EXPLICIT_ARTIFACT_RE, (_full, rawAttrs: string, inner: string) => {
    const attrs = parseAttributes(rawAttrs);
    const kind = normalizeArtifactKind(attrs.type, attrs.language);
    const title = attrs.title?.trim() || `${kind} Artifact`;
    const language = attrs.language?.trim() || attrs.type?.trim() || kind.toLowerCase();
    const content = inner.trim();
    if (content.length > 0) {
      results.push({
        ...(attrs.id ? { externalId: attrs.id } : {}),
        kind,
        title,
        language,
        content,
      });
    }
    return "";
  });

  // 2. Fallback: extract substantial renderable fenced blocks (HTML, SVG, React JSX/TSX, CSV, Mermaid, or >= 12-line code)
  let match: RegExpExecArray | null;
  FENCED_BLOCK_RE.lastIndex = 0;
  while ((match = FENCED_BLOCK_RE.exec(stripped)) !== null) {
    const lang = (match[1] ?? "").trim().toLowerCase();
    const meta = (match[2] ?? "").trim();
    const body = (match[3] ?? "").trim();
    if (!body) continue;

    const lineCount = body.split(/\r?\n/).length;
    const isRichKind = ["html", "svg", "jsx", "tsx", "mermaid", "csv"].includes(lang);
    const explicitlyMarked = /\bartifact\b/i.test(meta) || /title\s*=/i.test(meta);
    if (!isRichKind && !explicitlyMarked && lineCount < 12) {
      continue;
    }

    const kind = normalizeArtifactKind(undefined, lang);
    const titleMatch = /title="([^"]+)"/i.exec(meta);
    const title =
      titleMatch?.[1]?.trim() ||
      (lang ? `${lang.toUpperCase()} Snippet` : "Code Artifact");

    results.push({
      kind,
      title,
      ...(lang ? { language: lang } : {}),
      content: body,
    });
  }

  return results;
};
