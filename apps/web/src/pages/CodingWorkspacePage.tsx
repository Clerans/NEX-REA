import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Code2, FolderGit2, Play, Plus, Terminal } from "lucide-react";
import { apiFetch } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { useToast } from "@/lib/toast";
import type { CodingTaskItem, RepositoryConnectionItem } from "@/lib/types";
import { Button } from "@/components/ui/Button";
import { Input, Textarea } from "@/components/ui/Input";

export function CodingWorkspacePage() {
  const { activeWorkspaceId } = useAuth();
  const { toast } = useToast();
  const qc = useQueryClient();

  const [repoName, setRepoName] = useState("");
  const [localPath, setLocalPath] = useState("");
  const [selectedRepoId, setSelectedRepoId] = useState("");
  const [objective, setObjective] = useState("");
  const [inspectPaths, setInspectPaths] = useState("package.json");
  const [verifyCommands, setVerifyCommands] = useState("git status");
  const [patchFile, setPatchFile] = useState("");
  const [patchContent, setPatchContent] = useState("");
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null);

  const reposQuery = useQuery({
    queryKey: ["coding-repos", activeWorkspaceId],
    enabled: Boolean(activeWorkspaceId),
    queryFn: () =>
      apiFetch<{ repositories: RepositoryConnectionItem[] }>(
        `/api/v1/coding/repositories?workspaceId=${activeWorkspaceId}`,
      ),
  });

  const taskDetailQuery = useQuery({
    queryKey: ["coding-task", selectedTaskId],
    enabled: Boolean(selectedTaskId),
    queryFn: () => apiFetch<{ task: CodingTaskItem }>(`/api/v1/coding/tasks/${selectedTaskId}`),
  });

  const connectRepoMutation = useMutation({
    mutationFn: () =>
      apiFetch<{ repository: RepositoryConnectionItem }>("/api/v1/coding/repositories", {
        method: "POST",
        body: {
          workspaceId: activeWorkspaceId,
          name: repoName,
          provider: "LOCAL",
          localPath,
        },
      }),
    onSuccess: (data) => {
      setRepoName("");
      setLocalPath("");
      setSelectedRepoId(data.repository.id);
      qc.invalidateQueries({ queryKey: ["coding-repos", activeWorkspaceId] });
      toast({ title: "Repository connected.", variant: "success" });
    },
    onError: (err: Error) => toast({ title: err.message, variant: "error" }),
  });

  const runTaskMutation = useMutation({
    mutationFn: () => {
      const cmdParts = verifyCommands.trim().split(/\s+/).filter(Boolean);
      const verifyCommand =
        cmdParts.length > 0 && ["git", "npm", "npx", "node"].includes(cmdParts[0]!)
          ? { command: cmdParts[0] as "git" | "npm" | "npx" | "node", args: cmdParts.slice(1) }
          : undefined;
      const proposedPatches =
        patchFile.trim() && patchContent
          ? [{ relativePath: patchFile.trim(), proposedContent: patchContent }]
          : [];
      return apiFetch<{ task: CodingTaskItem }>("/api/v1/coding/tasks", {
        method: "POST",
        body: {
          workspaceId: activeWorkspaceId,
          repositoryId: selectedRepoId || reposQuery.data?.repositories[0]?.id,
          taskPrompt: objective,
          ...(verifyCommand ? { verifyCommand } : {}),
          proposedPatches,
        },
      });
    },
    onSuccess: (data) => {
      setSelectedTaskId(data.task.id);
      toast({ title: "Coding task executed.", variant: "success" });
    },
    onError: (err: Error) => toast({ title: err.message, variant: "error" }),
  });

  const approveChangesMutation = useMutation({
    mutationFn: (taskId: string) =>
      apiFetch(`/api/v1/coding/tasks/${taskId}/approve-changes`, { method: "POST" }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["coding-task", selectedTaskId] });
      toast({ title: "Proposed changes approved and applied.", variant: "success" });
    },
    onError: (err: Error) => toast({ title: err.message, variant: "error" }),
  });

  const repos = reposQuery.data?.repositories ?? [];
  const activeTask = taskDetailQuery.data?.task;

  return (
    <div className="mx-auto max-w-6xl space-y-6 p-6">
      <header className="border-b border-border pb-4">
        <h1 className="font-serif text-2xl font-semibold text-foreground">
          Coding Agent Workspace
        </h1>
        <p className="text-sm text-muted">
          Authorized repository inspection, allowlisted command verification, and human-approved patch application.
        </p>
      </header>

      <div className="grid gap-6 lg:grid-cols-12">
        <div className="space-y-4 lg:col-span-5">
          <section className="space-y-2.5 rounded-xl border border-border bg-surface p-4">
            <div className="flex items-center gap-2">
              <FolderGit2 className="h-4 w-4 text-accent" />
              <h2 className="text-sm font-semibold text-foreground">Connect Local Repository</h2>
            </div>
            <Input
              placeholder="Repository name"
              value={repoName}
              onChange={(e) => setRepoName(e.target.value)}
            />
            <Input
              placeholder="Authorized local path"
              value={localPath}
              onChange={(e) => setLocalPath(e.target.value)}
            />
            <Button
              variant="outline"
              size="sm"
              className="w-full"
              disabled={!repoName.trim() || !localPath.trim() || connectRepoMutation.isPending}
              onClick={() => connectRepoMutation.mutate()}
            >
              <Plus className="h-3.5 w-3.5" />
              Connect Repository
            </Button>
          </section>

          <section className="space-y-3 rounded-xl border border-border bg-surface p-4">
            <div className="flex items-center gap-2">
              <Code2 className="h-4 w-4 text-accent" />
              <h2 className="text-sm font-semibold text-foreground">Run Coding Task</h2>
            </div>
            <select
              value={selectedRepoId || repos[0]?.id || ""}
              onChange={(e) => setSelectedRepoId(e.target.value)}
              className="h-9 w-full rounded-lg border border-border bg-surface px-2.5 text-xs text-foreground"
            >
              <option value="">Select connected repository...</option>
              {repos.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.name} ({r.defaultBranch})
                </option>
              ))}
            </select>
            <Textarea
              rows={2}
              placeholder="Task objective..."
              value={objective}
              onChange={(e) => setObjective(e.target.value)}
            />
            <Input
              placeholder="Files to inspect (comma-separated)"
              value={inspectPaths}
              onChange={(e) => setInspectPaths(e.target.value)}
            />
            <Textarea
              rows={2}
              placeholder="Allowlisted verification commands (one per line)"
              value={verifyCommands}
              onChange={(e) => setVerifyCommands(e.target.value)}
            />
            <Input
              placeholder="Optional target file to stage patch (e.g., notes.md)"
              value={patchFile}
              onChange={(e) => setPatchFile(e.target.value)}
            />
            {patchFile.trim() && (
              <Textarea
                rows={3}
                placeholder="Proposed file content..."
                value={patchContent}
                onChange={(e) => setPatchContent(e.target.value)}
              />
            )}
            <Button
              className="w-full"
              disabled={!objective.trim() || repos.length === 0 || runTaskMutation.isPending}
              onClick={() => runTaskMutation.mutate()}
            >
              <Play className="h-4 w-4" />
              Execute Coding Task
            </Button>
          </section>
        </div>

        <div className="lg:col-span-7">
          {!activeTask ? (
            <div className="flex h-64 flex-col items-center justify-center rounded-xl border border-dashed border-border p-8 text-center">
              <Terminal className="mb-2 h-8 w-8 text-muted" />
              <p className="text-sm font-medium text-foreground">
                Run a coding task to inspect command logs and staged diffs
              </p>
            </div>
          ) : (
            <div className="space-y-4 rounded-xl border border-border bg-surface p-5">
              <div className="flex items-center justify-between border-b border-border pb-3">
                <div>
                  <h2 className="text-base font-semibold text-foreground">
                    {activeTask.objective}
                  </h2>
                  <p className="text-xs text-muted">
                    Status: {activeTask.status} · Branch: {activeTask.branchName}
                  </p>
                </div>
                {activeTask.status === "AWAITING_APPROVAL" && (
                  <Button
                    size="sm"
                    onClick={() => approveChangesMutation.mutate(activeTask.id)}
                    disabled={approveChangesMutation.isPending}
                  >
                    <Check className="h-4 w-4" />
                    Approve & Apply Patch
                  </Button>
                )}
              </div>

              {activeTask.summary && (
                <p className="text-xs text-foreground">{activeTask.summary}</p>
              )}

              {(activeTask.executionRecords ?? []).length > 0 && (
                <div>
                  <h3 className="mb-2 text-xs font-semibold uppercase tracking-wider text-muted">
                    Command Verification Logs
                  </h3>
                  <div className="space-y-2">
                    {activeTask.executionRecords?.map((rec) => (
                      <div key={rec.id} className="rounded-lg border border-border bg-surface-muted/40 p-3 text-xs">
                        <div className="flex items-center justify-between font-mono font-semibold">
                          <span>$ {rec.command}</span>
                          <span>exit {rec.exitCode ?? 0}</span>
                        </div>
                        {rec.stdoutExcerpt && (
                          <pre className="mt-2 max-h-36 overflow-auto rounded bg-surface p-2 text-[11px] text-foreground">
                            {rec.stdoutExcerpt}
                          </pre>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {(activeTask.changeSets ?? []).map((cs) => (
                <div key={cs.id}>
                  <div className="mb-2 flex items-center justify-between">
                    <h3 className="text-xs font-semibold uppercase tracking-wider text-muted">
                      Unified Diff ({cs.status})
                    </h3>
                    <span className="text-[11px] text-muted">
                      {cs.changedFilesJson.join(", ")}
                    </span>
                  </div>
                  <pre className="max-h-72 overflow-auto rounded-lg border border-border bg-surface-muted/60 p-3 font-mono text-[11px] text-foreground">
                    {cs.diffText || "No changes."}
                  </pre>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
