import { useMemo, useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { Check, Copy, Code2, Sparkles } from "lucide-react";
import type { ArtifactKind } from "@nexvision/artifacts";
import { cn } from "@/lib/utils";

const normalizeKind = (rawType?: string, language?: string): ArtifactKind => {
  const value = (rawType ?? language ?? "").trim().toLowerCase();
  if (value === "react" || value === "jsx" || value === "tsx" || value === "application/vnd.ant.react") return "REACT";
  if (value === "html" || value === "text/html" || value === "svg" || value === "image/svg+xml") return "HTML";
  if (value === "markdown" || value === "md" || value === "text/markdown") return "MARKDOWN";
  if (value === "json" || value === "application/json" || value === "csv" || value === "yaml" || value === "yml" || value === "data") return "DATA";
  return "CODE";
};

interface ExtractedArtifactTag {
  readonly id?: string;
  readonly kind: ArtifactKind;
  readonly title: string;
  readonly language: string;
  readonly content: string;
}

const KEYWORD_SET = new Set([
  "const",
  "let",
  "var",
  "function",
  "return",
  "if",
  "else",
  "for",
  "while",
  "switch",
  "case",
  "break",
  "import",
  "export",
  "from",
  "default",
  "async",
  "await",
  "try",
  "catch",
  "throw",
  "new",
  "class",
  "extends",
  "interface",
  "type",
  "enum",
  "public",
  "private",
  "readonly",
  "def",
  "in",
  "not",
  "and",
  "or",
  "SELECT",
  "FROM",
  "WHERE",
  "INSERT",
  "UPDATE",
  "DELETE",
  "CREATE",
  "TABLE",
  "true",
  "false",
  "null",
  "undefined",
]);

function highlightCodeLine(line: string): React.ReactNode {
  // Deterministic zero-HTML tokenizer so untrusted code is strictly escaped via React text nodes
  const tokenRe = /(\/\/.*$|#.*$|"(?:\\.|[^"])*"|'(?:\\.|[^'])*'|`(?:\\.|[^`])*`|\b\d+(?:\.\d+)?\b|\b[A-Za-z_][A-Za-z0-9_]*\b)/g;
  const parts: React.ReactNode[] = [];
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let idx = 0;

  while ((match = tokenRe.exec(line)) !== null) {
    if (match.index > lastIndex) {
      parts.push(line.slice(lastIndex, match.index));
    }
    const token = match[0];
    if (token.startsWith("//") || token.startsWith("#")) {
      parts.push(
        <span key={idx++} className="text-muted italic">
          {token}
        </span>,
      );
    } else if (token.startsWith('"') || token.startsWith("'") || token.startsWith("`")) {
      parts.push(
        <span key={idx++} className="text-emerald-600 dark:text-emerald-400">
          {token}
        </span>,
      );
    } else if (/^\d/.test(token)) {
      parts.push(
        <span key={idx++} className="text-amber-600 dark:text-amber-400">
          {token}
        </span>,
      );
    } else if (KEYWORD_SET.has(token)) {
      parts.push(
        <span key={idx++} className="font-medium text-accent">
          {token}
        </span>,
      );
    } else {
      parts.push(token);
    }
    lastIndex = match.index + token.length;
  }

  if (lastIndex < line.length) {
    parts.push(line.slice(lastIndex));
  }
  return parts.length > 0 ? parts : line;
}

const NV_ARTIFACT_BLOCK_RE = /<nvArtifact\b([^>]*)>([\s\S]*?)<\/nvArtifact>/gi;

const parseNvArtifactTags = (raw: string): { cleanMarkdown: string; tags: ExtractedArtifactTag[] } => {
  const tags: ExtractedArtifactTag[] = [];
  const cleanMarkdown = raw.replace(NV_ARTIFACT_BLOCK_RE, (_full, rawAttrs: string, inner: string) => {
    const attrs: Record<string, string> = {};
    const attrRe = /([a-zA-Z0-9_-]+)\s*=\s*"([^"]*)"/g;
    let m: RegExpExecArray | null;
    while ((m = attrRe.exec(rawAttrs)) !== null) {
      if (m[1] && m[2] !== undefined) attrs[m[1].toLowerCase()] = m[2];
    }
    const kind = normalizeKind(attrs.type, attrs.language);
    const title = attrs.title?.trim() || `${kind} Artifact`;
    const language = attrs.language?.trim() || attrs.type?.trim() || kind.toLowerCase();
    const content = inner.trim();
    if (content) {
      tags.push({
        ...(attrs.id ? { id: attrs.id } : {}),
        kind,
        title,
        language,
        content,
      });
    }
    return "";
  });
  return { cleanMarkdown: cleanMarkdown.trim(), tags };
};

export function MarkdownRenderer({
  content,
  onOpenArtifact,
  className,
}: {
  readonly content: string;
  readonly onOpenArtifact?: (candidate: {
    readonly kind: ArtifactKind;
    readonly title: string;
    readonly language?: string;
    readonly content: string;
  }) => void;
  readonly className?: string;
}) {
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const { cleanMarkdown, tags } = useMemo(() => parseNvArtifactTags(content), [content]);

  const handleCopy = async (text: string, key: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      setTimeout(() => setCopiedKey((cur) => (cur === key ? null : cur)), 1800);
    } catch {
      // Clipboard API unavailable in headless restricted origin
    }
  };

  return (
    <div className={cn("space-y-3 text-sm leading-relaxed text-foreground", className)}>
      {cleanMarkdown && (
        <ReactMarkdown
          remarkPlugins={[remarkGfm]}
          components={{
            h1: ({ children }) => <h1 className="font-serif text-xl font-semibold tracking-tight">{children}</h1>,
            h2: ({ children }) => <h2 className="font-serif text-lg font-semibold tracking-tight">{children}</h2>,
            h3: ({ children }) => <h3 className="text-base font-semibold">{children}</h3>,
            p: ({ children }) => <p className="whitespace-pre-wrap break-words">{children}</p>,
            ul: ({ children }) => <ul className="list-disc space-y-1 pl-5">{children}</ul>,
            ol: ({ children }) => <ol className="list-decimal space-y-1 pl-5">{children}</ol>,
            blockquote: ({ children }) => (
              <blockquote className="border-l-2 border-accent/50 pl-3 text-muted italic">{children}</blockquote>
            ),
            table: ({ children }) => (
              <div className="overflow-x-auto rounded-lg border border-border">
                <table className="w-full border-collapse text-xs">{children}</table>
              </div>
            ),
            th: ({ children }) => (
              <th className="border-b border-border bg-surface-muted px-3 py-2 text-left font-semibold">{children}</th>
            ),
            td: ({ children }) => <td className="border-b border-border/60 px-3 py-1.5">{children}</td>,
            a: ({ href, children }) => {
              const safeHref =
                href && /^(https?:|mailto:|\/|#)/i.test(href) ? href : undefined;
              return (
                <a
                  href={safeHref}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-accent underline underline-offset-2 hover:opacity-80"
                >
                  {children}
                </a>
              );
            },
            code: ({ className: codeClass, children }) => {
              const match = /language-([a-zA-Z0-9_+-]+)/.exec(codeClass || "");
              const rawText = String(children).replace(/\n$/, "");
              const isBlock = Boolean(match) || rawText.includes("\n");
              if (!isBlock) {
                return (
                  <code className="rounded bg-surface-muted px-1.5 py-0.5 font-mono text-[12px] text-foreground">
                    {rawText}
                  </code>
                );
              }
              const lang = match?.[1] ?? "text";
              const key = `${lang}-${rawText.slice(0, 24)}-${rawText.length}`;
              const lines = rawText.split("\n");
              return (
                <div className="my-2 overflow-hidden rounded-xl border border-border bg-surface-muted/70">
                  <div className="flex items-center justify-between border-b border-border bg-surface-muted px-3 py-1.5 text-[11px] text-muted">
                    <span className="font-mono uppercase">{lang}</span>
                    <div className="flex items-center gap-1.5">
                      {onOpenArtifact && (
                        <button
                          type="button"
                          onClick={() =>
                            onOpenArtifact({
                              kind: normalizeKind(undefined, lang),
                              title: `${lang.toUpperCase()} Artifact`,
                              language: lang,
                              content: rawText,
                            })
                          }
                          className="inline-flex items-center gap-1 rounded px-2 py-0.5 text-foreground hover:bg-border/60 cursor-pointer"
                        >
                          <Sparkles className="h-3 w-3 text-accent" />
                          Open Artifact
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => void handleCopy(rawText, key)}
                        className="inline-flex items-center gap-1 rounded px-2 py-0.5 text-foreground hover:bg-border/60 cursor-pointer"
                      >
                        {copiedKey === key ? (
                          <>
                            <Check className="h-3 w-3 text-success" />
                            Copied
                          </>
                        ) : (
                          <>
                            <Copy className="h-3 w-3" />
                            Copy
                          </>
                        )}
                      </button>
                    </div>
                  </div>
                  <pre className="overflow-x-auto p-3 font-mono text-xs leading-5">
                    <code>
                      {lines.map((line, i) => (
                        <div key={i} className="min-h-[1.25rem]">
                          {highlightCodeLine(line)}
                        </div>
                      ))}
                    </code>
                  </pre>
                </div>
              );
            },
          }}
        >
          {cleanMarkdown}
        </ReactMarkdown>
      )}

      {tags.map((tag, idx) => (
        <div
          key={`${tag.title}-${idx}`}
          className="flex items-center justify-between rounded-xl border border-border bg-surface p-3 shadow-xs"
        >
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-accent/12 text-accent">
              <Code2 className="h-4 w-4" />
            </div>
            <div>
              <p className="text-xs font-semibold text-foreground">{tag.title}</p>
              <p className="text-[11px] text-muted">
                {tag.kind} · {tag.language}
              </p>
            </div>
          </div>
          {onOpenArtifact && (
            <button
              type="button"
              onClick={() =>
                onOpenArtifact({
                  kind: tag.kind,
                  title: tag.title,
                  language: tag.language,
                  content: tag.content,
                })
              }
              className="rounded-lg border border-border bg-surface-muted px-3 py-1.5 text-xs font-medium text-foreground hover:bg-border/60 cursor-pointer"
            >
              Open preview
            </button>
          )}
        </div>
      ))}
    </div>
  );
}
