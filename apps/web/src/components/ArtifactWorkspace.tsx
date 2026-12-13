import { useEffect, useMemo, useRef, useState } from "react";
import {
  buildSandboxedPreviewHtml,
  SANDBOX_IFRAME_FLAGS,
  SANDBOX_WATCHDOG_TIMEOUT_MS,
  type ArtifactKind,
} from "@nexvision/artifacts";
import {
  Check,
  Code2,
  Copy,
  Download,
  Eye,
  History,
  Lock,
  RotateCcw,
  Save,
  ShieldAlert,
  X,
} from "lucide-react";
import type { ArtifactItem, ArtifactVersionItem } from "@/lib/types";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Textarea } from "@/components/ui/Input";

export interface ArtifactWorkspaceProps {
  readonly artifact: ArtifactItem;
  readonly versions: readonly ArtifactVersionItem[];
  readonly isSaving?: boolean;
  readonly onSaveVersion?: (input: {
    readonly artifactId: string;
    readonly content: string;
    readonly changeSummary: string;
  }) => Promise<void>;
  readonly onClose: () => void;
}

const FILE_EXT_BY_KIND: Record<ArtifactKind, string> = {
  HTML: "html",
  REACT: "tsx",
  MARKDOWN: "md",
  CODE: "txt",
  DATA: "json",
};

export function ArtifactWorkspace({
  artifact,
  versions,
  isSaving = false,
  onSaveVersion,
  onClose,
}: ArtifactWorkspaceProps) {
  const [tab, setTab] = useState<"preview" | "code" | "history">("preview");
  const [selectedVersionNum, setSelectedVersionNum] = useState<number>(
    versions[0]?.versionNumber ?? artifact.latestVersionNumber,
  );
  const [draftContent, setDraftContent] = useState<string>(versions[0]?.content ?? "");
  const [changeSummary, setChangeSummary] = useState<string>("");
  const [copied, setCopied] = useState(false);
  const [sandboxRuntimeError, setSandboxRuntimeError] = useState<string | null>(null);
  const [sandboxRenderNonce, setSandboxRenderNonce] = useState(0);
  const [terminatedReason, setTerminatedReason] = useState<string | null>(null);
  const lastHeartbeatAtRef = useRef<number>(Date.now());
  const msgCounterRef = useRef<{ windowStart: number; count: number }>({
    windowStart: Date.now(),
    count: 0,
  });

  const activeVersion =
    versions.find((v) => v.versionNumber === selectedVersionNum) ?? versions[0];

  useEffect(() => {
    const newest = versions[0];
    if (newest) {
      setSelectedVersionNum(newest.versionNumber);
      setDraftContent(newest.content);
      setTerminatedReason(null);
      setSandboxRenderNonce((n) => n + 1);
    }
  }, [artifact.id, versions]);

  const previewTargetContent = tab === "code" ? draftContent : (activeVersion?.content ?? draftContent);

  const sandboxBuild = useMemo(() => {
    if (!previewTargetContent.trim()) {
      return {
        html: "",
        csp: "",
        allowsScripts: false,
        instanceId: "",
        warnings: ["Empty artifact content."],
        error: null as string | null,
      };
    }
    try {
      const res = buildSandboxedPreviewHtml({
        kind: artifact.kind,
        title: artifact.title,
        content: previewTargetContent,
        language: activeVersion?.language ?? artifact.language,
        instanceId: `sbx-${artifact.id.slice(0, 8)}-${sandboxRenderNonce}`,
      });
      return { ...res, error: null as string | null };
    } catch (err) {
      const msg =
        err instanceof Error
          ? err.message
          : typeof err === "object" && err !== null && "message" in err && typeof err.message === "string"
            ? err.message
            : "Failed to render sandboxed preview.";
      return {
        html: "",
        csp: "",
        allowsScripts: false,
        instanceId: "",
        warnings: [],
        error: msg,
      };
    }
  }, [
    artifact.id,
    artifact.kind,
    artifact.language,
    artifact.title,
    activeVersion?.language,
    previewTargetContent,
    sandboxRenderNonce,
  ]);

  useEffect(() => {
    setSandboxRuntimeError(null);
    setTerminatedReason(null);
    lastHeartbeatAtRef.current = Date.now();
  }, [sandboxBuild.instanceId]);

  // Parent-controlled sandbox heartbeat watchdog, message burst throttle, and listener cleanup
  useEffect(() => {
    const activeInstanceId = sandboxBuild.instanceId;
    if (!sandboxBuild.allowsScripts || !activeInstanceId || terminatedReason || tab !== "preview") {
      return;
    }

    const handler = (event: MessageEvent) => {
      if (
        !event.data ||
        typeof event.data !== "object" ||
        event.data.source !== "nexvision-sandbox" ||
        event.data.instanceId !== activeInstanceId
      ) {
        return;
      }

      const now = Date.now();
      if (now - msgCounterRef.current.windowStart > 1000) {
        msgCounterRef.current = { windowStart: now, count: 0 };
      }
      msgCounterRef.current.count += 1;
      if (msgCounterRef.current.count > 30) {
        setTerminatedReason(
          "Sandbox terminated automatically due to excessive cross-frame message flooding.",
        );
        return;
      }

      if (event.data.type === "heartbeat") {
        lastHeartbeatAtRef.current = now;
      } else if (event.data.type === "runtime-error") {
        setSandboxRuntimeError(String(event.data.message ?? "Unknown sandbox runtime error"));
      }
    };

    window.addEventListener("message", handler);
    const watchdogTimer = setInterval(() => {
      if (Date.now() - lastHeartbeatAtRef.current > SANDBOX_WATCHDOG_TIMEOUT_MS) {
        setTerminatedReason(
          `Sandbox stopped responding (no heartbeat within ${SANDBOX_WATCHDOG_TIMEOUT_MS}ms) and was terminated.`,
        );
      }
    }, 1000);

    return () => {
      window.removeEventListener("message", handler);
      clearInterval(watchdogTimer);
    };
  }, [sandboxBuild.allowsScripts, sandboxBuild.instanceId, terminatedReason, tab]);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(previewTargetContent);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // Ignore clipboard rejection in restricted browser context
    }
  };

  const handleExport = () => {
    const ext =
      artifact.language?.toLowerCase() || FILE_EXT_BY_KIND[artifact.kind] || "txt";
    const safeTitle = artifact.title.toLowerCase().replace(/[^a-z0-9_-]+/g, "-") || "artifact";
    const blob = new Blob([previewTargetContent], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${safeTitle}-v${activeVersion?.versionNumber ?? 1}.${ext}`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleSave = async () => {
    if (!onSaveVersion || !draftContent.trim()) return;
    await onSaveVersion({
      artifactId: artifact.id,
      content: draftContent,
      changeSummary: changeSummary.trim() || `Edited version ${artifact.latestVersionNumber + 1}`,
    });
    setChangeSummary("");
    setTab("preview");
  };

  return (
    <aside
      aria-label="Artifact Workspace"
      data-testid="artifact-workspace"
      className="flex h-full w-full flex-col border-l border-border bg-surface"
    >
      {/* Header */}
      <div className="flex items-center justify-between gap-2 border-b border-border px-4 py-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <h2 className="truncate text-sm font-semibold text-foreground">{artifact.title}</h2>
            <Badge variant="accent">{artifact.kind}</Badge>
            <Badge>v{activeVersion?.versionNumber ?? artifact.latestVersionNumber}</Badge>
          </div>
          <div className="mt-1 flex items-center gap-1.5 text-[11px] text-muted">
            <Lock className="h-3 w-3 text-success" />
            <span>Isolated sandbox (`{SANDBOX_IFRAME_FLAGS}` · no cookies · `connect-src &apos;none&apos;`)</span>
          </div>
        </div>
        <div className="flex items-center gap-1">
          <Button variant="ghost" size="icon" onClick={() => void handleCopy()} title="Copy source">
            {copied ? <Check className="h-4 w-4 text-success" /> : <Copy className="h-4 w-4" />}
          </Button>
          <Button variant="ghost" size="icon" onClick={handleExport} title="Export artifact file">
            <Download className="h-4 w-4" />
          </Button>
          <Button variant="ghost" size="icon" onClick={onClose} aria-label="Close artifact panel">
            <X className="h-4 w-4" />
          </Button>
        </div>
      </div>

      {/* Mode Tabs */}
      <div className="flex items-center justify-between border-b border-border bg-surface-muted/40 px-4 py-2">
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => setTab("preview")}
            className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-xs font-medium cursor-pointer ${
              tab === "preview"
                ? "bg-surface text-foreground shadow-xs"
                : "text-muted hover:text-foreground"
            }`}
          >
            <Eye className="h-3.5 w-3.5" />
            Preview
          </button>
          <button
            type="button"
            onClick={() => setTab("code")}
            className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-xs font-medium cursor-pointer ${
              tab === "code"
                ? "bg-surface text-foreground shadow-xs"
                : "text-muted hover:text-foreground"
            }`}
          >
            <Code2 className="h-3.5 w-3.5" />
            Source &amp; Edit
          </button>
          <button
            type="button"
            onClick={() => setTab("history")}
            className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-xs font-medium cursor-pointer ${
              tab === "history"
                ? "bg-surface text-foreground shadow-xs"
                : "text-muted hover:text-foreground"
            }`}
          >
            <History className="h-3.5 w-3.5" />
            History ({versions.length})
          </button>
        </div>
        {versions.length > 1 && (
          <select
            aria-label="Select artifact version"
            value={selectedVersionNum}
            onChange={(e) => {
              const num = Number(e.target.value);
              setSelectedVersionNum(num);
              const found = versions.find((v) => v.versionNumber === num);
              if (found) setDraftContent(found.content);
            }}
            className="rounded-md border border-border bg-surface px-2 py-1 text-xs text-foreground"
          >
            {versions.map((v) => (
              <option key={v.id} value={v.versionNumber}>
                v{v.versionNumber}
              </option>
            ))}
          </select>
        )}
      </div>

      {/* Body */}
      <div className="flex-1 overflow-y-auto p-4">
        {sandboxBuild.warnings.length > 0 && (
          <div className="mb-3 flex items-start gap-2 rounded-lg border border-warning/40 bg-warning/10 p-2.5 text-xs text-warning">
            <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" />
            <div>{sandboxBuild.warnings.join(" ")}</div>
          </div>
        )}

        {(sandboxBuild.error || sandboxRuntimeError) && (
          <div className="mb-3 rounded-lg border border-destructive/40 bg-destructive/10 p-2.5 text-xs text-destructive">
            {sandboxBuild.error || sandboxRuntimeError}
          </div>
        )}

        {tab === "preview" && !sandboxBuild.error && terminatedReason && (
          <div
            role="alert"
            data-testid="sandbox-terminated-banner"
            className="flex flex-col items-start gap-3 rounded-xl border border-destructive/40 bg-destructive/10 p-4 text-xs text-destructive"
          >
            <div className="flex items-center gap-2 font-semibold">
              <ShieldAlert className="h-4 w-4 shrink-0" />
              <span>Sandbox Execution Terminated</span>
            </div>
            <p>{terminatedReason}</p>
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                setTerminatedReason(null);
                setSandboxRenderNonce((n) => n + 1);
              }}
            >
              <RotateCcw className="h-3.5 w-3.5" />
              Recreate Sandbox
            </Button>
          </div>
        )}

        {tab === "preview" && !sandboxBuild.error && !terminatedReason && (
          <iframe
            key={sandboxBuild.instanceId || sandboxRenderNonce}
            data-testid="artifact-sandbox-frame"
            title={`Sandboxed preview: ${artifact.title}`}
            sandbox={SANDBOX_IFRAME_FLAGS}
            referrerPolicy="no-referrer"
            srcDoc={sandboxBuild.html}
            className="h-[520px] w-full rounded-xl border border-border bg-white dark:bg-[#141413]"
          />
        )}

        {tab === "code" && (
          <div className="space-y-3">
            <Textarea
              aria-label="Artifact source editor"
              value={draftContent}
              onChange={(e) => setDraftContent(e.target.value)}
              rows={18}
              className="font-mono text-xs leading-5"
            />
            {onSaveVersion && (
              <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
                <input
                  type="text"
                  placeholder="Change summary (e.g. Updated layout styling)"
                  value={changeSummary}
                  onChange={(e) => setChangeSummary(e.target.value)}
                  className="h-9 flex-1 rounded-lg border border-border bg-surface px-3 text-xs text-foreground"
                />
                <Button
                  size="sm"
                  disabled={isSaving || !draftContent.trim()}
                  onClick={() => void handleSave()}
                >
                  <Save className="h-3.5 w-3.5" />
                  {isSaving ? "Saving..." : "Save New Version"}
                </Button>
              </div>
            )}
          </div>
        )}

        {tab === "history" && (
          <div className="space-y-2">
            {versions.map((v) => (
              <button
                key={v.id}
                type="button"
                onClick={() => {
                  setSelectedVersionNum(v.versionNumber);
                  setDraftContent(v.content);
                  setTab("preview");
                }}
                className={`flex w-full items-center justify-between rounded-xl border p-3 text-left transition-colors cursor-pointer ${
                  v.versionNumber === selectedVersionNum
                    ? "border-accent bg-accent/8"
                    : "border-border bg-surface hover:bg-surface-muted/60"
                }`}
              >
                <div>
                  <p className="text-xs font-semibold text-foreground">
                    Version {v.versionNumber}
                    {v.changeSummary ? ` — ${v.changeSummary}` : ""}
                  </p>
                  <p className="mt-0.5 text-[11px] text-muted">
                    {new Date(v.createdAt).toLocaleString()}
                  </p>
                </div>
                <Badge variant={v.versionNumber === artifact.latestVersionNumber ? "accent" : "default"}>
                  {v.versionNumber === artifact.latestVersionNumber ? "Latest" : "View"}
                </Badge>
              </button>
            ))}
          </div>
        )}
      </div>
    </aside>
  );
}
