import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router";
import { CalendarClock, Play, Plus, Save, Trash2, Workflow } from "lucide-react";
import { apiFetch } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { useToast } from "@/lib/toast";
import type {
  WorkflowDefinitionItem,
  WorkflowEdgeItem,
  WorkflowExecutionItem,
  WorkflowNodeItem,
} from "@/lib/types";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";

const NODE_PALETTE = [
  { type: "TRIGGER_MANUAL", label: "Manual Trigger" },
  { type: "AI_GENERATE", label: "AI Generation" },
  { type: "AGENT_SPECIALIST", label: "Specialist Agent" },
  { type: "KNOWLEDGE_SEARCH", label: "Knowledge Search" },
  { type: "TOOL_CALL", label: "Tool Execution" },
  { type: "LOGIC_CONDITION", label: "Condition" },
  { type: "LOGIC_LOOP", label: "Bounded Loop" },
  { type: "OUTPUT_REPORT", label: "Save Report" },
];

export function WorkflowBuilderPage() {
  const { activeWorkspaceId } = useAuth();
  const { toast } = useToast();
  const qc = useQueryClient();

  const [selectedWorkflowId, setSelectedWorkflowId] = useState<string | null>(null);
  const [name, setName] = useState("Research & Report Pipeline");
  const [nodes, setNodes] = useState<WorkflowNodeItem[]>([
    {
      key: "trigger-1",
      type: "TRIGGER_MANUAL",
      label: "Manual Trigger",
      position: { x: 40, y: 60 },
      config: {},
    },
    {
      key: "search-1",
      type: "KNOWLEDGE_SEARCH",
      label: "Search Workspace Docs",
      position: { x: 260, y: 60 },
      config: { query: "architecture" },
    },
    {
      key: "out-1",
      type: "OUTPUT_REPORT",
      label: "Generate Report",
      position: { x: 490, y: 60 },
      config: {},
    },
  ]);
  const [edges, setEdges] = useState<WorkflowEdgeItem[]>([
    { id: "e1", source: "trigger-1", target: "search-1" },
    { id: "e2", source: "search-1", target: "out-1" },
  ]);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>("trigger-1");
  const [connectFrom, setConnectFrom] = useState<string>("trigger-1");
  const [connectTo, setConnectTo] = useState<string>("search-1");
  const [lastExecution, setLastExecution] = useState<WorkflowExecutionItem | null>(null);

  const workflowsQuery = useQuery({
    queryKey: ["workflows", activeWorkspaceId],
    enabled: Boolean(activeWorkspaceId),
    queryFn: () =>
      apiFetch<{ workflows: WorkflowDefinitionItem[] }>(
        `/api/v1/workflows?workspaceId=${activeWorkspaceId}`,
      ),
  });

  const saveMutation = useMutation({
    mutationFn: () => {
      if (selectedWorkflowId) {
        return apiFetch<{ workflow: WorkflowDefinitionItem }>(
          `/api/v1/workflows/${selectedWorkflowId}`,
          {
            method: "PATCH",
            body: { name, nodes, edges },
          },
        );
      }
      return apiFetch<{ workflow: WorkflowDefinitionItem }>(
        "/api/v1/workflows",
        {
          method: "POST",
          body: { workspaceId: activeWorkspaceId, name, nodes, edges },
        },
      );
    },
    onSuccess: (data) => {
      setSelectedWorkflowId(data.workflow.id);
      qc.invalidateQueries({ queryKey: ["workflows", activeWorkspaceId] });
      toast({ title: "Workflow saved & DAG validated.", variant: "success" });
    },
    onError: (err: Error) => toast({ title: err.message, variant: "error" }),
  });

  const publishMutation = useMutation({
    mutationFn: () =>
      apiFetch(`/api/v1/workflows/${selectedWorkflowId}/publish`, { method: "POST" }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["workflows", activeWorkspaceId] });
      toast({ title: "Workflow version published.", variant: "success" });
    },
    onError: (err: Error) => toast({ title: err.message, variant: "error" }),
  });

  const runMutation = useMutation({
    mutationFn: () =>
      apiFetch<{ execution: WorkflowExecutionItem }>(
        `/api/v1/workflows/${selectedWorkflowId}/run`,
        {
          method: "POST",
          body: { input: { source: "manual-ui" } },
        },
      ),
    onSuccess: (data) => {
      setLastExecution(data.execution);
      toast({ title: `Workflow execution finished (${data.execution.status}).`, variant: "success" });
    },
    onError: (err: Error) => toast({ title: err.message, variant: "error" }),
  });

  const addNode = (type: string, label: string) => {
    const key = `${type.toLowerCase().slice(0, 6)}-${Date.now().toString().slice(-4)}`;
    const x = 60 + (nodes.length % 3) * 210;
    const y = 60 + Math.floor(nodes.length / 3) * 110;
    setNodes((prev) => [...prev, { key, type, label, position: { x, y }, config: {} }]);
    setSelectedNodeId(key);
  };

  const addEdge = () => {
    if (!connectFrom || !connectTo || connectFrom === connectTo) return;
    setEdges((prev) => [
      ...prev,
      { id: `e-${Date.now()}`, source: connectFrom, target: connectTo },
    ]);
  };

  const removeSelectedNode = () => {
    if (!selectedNodeId) return;
    setNodes((prev) => prev.filter((n) => n.key !== selectedNodeId));
    setEdges((prev) =>
      prev.filter((e) => e.source !== selectedNodeId && e.target !== selectedNodeId),
    );
    setSelectedNodeId(null);
  };

  const loadWorkflow = (wf: WorkflowDefinitionItem) => {
    setSelectedWorkflowId(wf.id);
    setName(wf.name);
    const v = wf.versions?.[0];
    if (v) {
      setNodes([...v.nodesJson]);
      setEdges([...v.edgesJson]);
      setSelectedNodeId(v.nodesJson[0]?.key ?? null);
    }
  };

  const selectedNode = nodes.find((n) => n.key === selectedNodeId) ?? null;
  const workflows = workflowsQuery.data?.workflows ?? [];

  return (
    <div className="mx-auto max-w-7xl space-y-5 p-6">
      <header className="flex flex-wrap items-center justify-between gap-4 border-b border-border pb-4">
        <div>
          <h1 className="font-serif text-2xl font-semibold text-foreground">
            Visual Workflow Automation
          </h1>
          <p className="text-sm text-muted">
            DAG-validated multi-step workflows with bounded loops, tool policies, and approval pauses.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Link to="/schedules">
            <Button variant="outline" size="sm">
              <CalendarClock className="h-4 w-4" />
              Schedules
            </Button>
          </Link>
          <Button variant="outline" size="sm" onClick={() => saveMutation.mutate()}>
            <Save className="h-4 w-4" />
            Save DAG
          </Button>
          {selectedWorkflowId && (
            <>
              <Button variant="outline" size="sm" onClick={() => publishMutation.mutate()}>
                Publish
              </Button>
              <Button size="sm" onClick={() => runMutation.mutate()}>
                <Play className="h-4 w-4" />
                Run Now
              </Button>
            </>
          )}
        </div>
      </header>

      <div className="grid gap-5 lg:grid-cols-12">
        {/* Palette & Saved Workflows */}
        <aside className="space-y-4 lg:col-span-3">
          <div className="space-y-2 rounded-xl border border-border bg-surface p-3.5">
            <label className="text-xs font-semibold text-foreground">Workflow Name</label>
            <Input value={name} onChange={(e) => setName(e.target.value)} />
          </div>

          <div className="rounded-xl border border-border bg-surface p-3.5">
            <h2 className="mb-2 text-xs font-semibold uppercase tracking-wider text-muted">
              Node Palette
            </h2>
            <div className="grid gap-1.5">
              {NODE_PALETTE.map((item) => (
                <button
                  key={item.type}
                  type="button"
                  onClick={() => addNode(item.type, item.label)}
                  className="flex items-center justify-between rounded-lg border border-border px-2.5 py-1.5 text-left text-xs text-foreground hover:bg-surface-muted"
                >
                  <span>{item.label}</span>
                  <Plus className="h-3.5 w-3.5 text-muted" />
                </button>
              ))}
            </div>
          </div>

          <div className="rounded-xl border border-border bg-surface p-3.5">
            <h2 className="mb-2 text-xs font-semibold uppercase tracking-wider text-muted">
              Saved Workflows
            </h2>
            {workflows.length === 0 ? (
              <p className="text-xs text-muted">None saved yet.</p>
            ) : (
              <ul className="space-y-1.5">
                {workflows.map((wf) => (
                  <li key={wf.id}>
                    <button
                      type="button"
                      onClick={() => loadWorkflow(wf)}
                      className={`w-full rounded-lg border px-2.5 py-1.5 text-left text-xs ${
                        selectedWorkflowId === wf.id
                          ? "border-accent bg-accent/10 font-medium"
                          : "border-border hover:bg-surface-muted"
                      }`}
                    >
                      {wf.name} (v{wf.currentVersion})
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </aside>

        {/* Graph Canvas + Node Inspector */}
        <div className="space-y-4 lg:col-span-9">
          <div className="relative h-80 overflow-auto rounded-xl border border-border bg-surface-muted/30 p-4">
            <svg className="pointer-events-none absolute inset-0 h-full w-full">
              {edges.map((edge) => {
                const src = nodes.find((n) => n.key === edge.source);
                const tgt = nodes.find((n) => n.key === edge.target);
                if (!src || !tgt) return null;
                return (
                  <line
                    key={edge.id}
                    x1={src.position.x + 85}
                    y1={src.position.y + 24}
                    x2={tgt.position.x + 85}
                    y2={tgt.position.y + 24}
                    stroke="currentColor"
                    strokeWidth={2}
                    className="text-accent/60"
                  />
                );
              })}
            </svg>

            {nodes.map((node) => (
              <button
                key={node.key}
                type="button"
                onClick={() => setSelectedNodeId(node.key)}
                style={{ left: node.position.x, top: node.position.y }}
                className={`absolute w-44 rounded-lg border p-2.5 text-left shadow-xs transition-colors ${
                  selectedNodeId === node.key
                    ? "border-accent bg-surface ring-2 ring-accent/25"
                    : "border-border bg-surface hover:border-accent/50"
                }`}
              >
                <div className="flex items-center gap-1.5">
                  <Workflow className="h-3.5 w-3.5 text-accent" />
                  <span className="truncate text-xs font-semibold text-foreground">
                    {node.label}
                  </span>
                </div>
                <p className="mt-1 truncate text-[10px] text-muted">{node.type}</p>
              </button>
            ))}
          </div>

          {/* Edge Connector & Selected Node Config */}
          <div className="grid gap-4 md:grid-cols-2">
            <div className="space-y-2.5 rounded-xl border border-border bg-surface p-4">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-muted">
                Connect Nodes
              </h3>
              <div className="flex items-center gap-2">
                <select
                  value={connectFrom}
                  onChange={(e) => setConnectFrom(e.target.value)}
                  className="h-8 flex-1 rounded-lg border border-border bg-surface px-2 text-xs"
                >
                  {nodes.map((n) => (
                    <option key={n.key} value={n.key}>
                      {n.label} ({n.key})
                    </option>
                  ))}
                </select>
                <span className="text-xs text-muted">→</span>
                <select
                  value={connectTo}
                  onChange={(e) => setConnectTo(e.target.value)}
                  className="h-8 flex-1 rounded-lg border border-border bg-surface px-2 text-xs"
                >
                  {nodes.map((n) => (
                    <option key={n.key} value={n.key}>
                      {n.label} ({n.key})
                    </option>
                  ))}
                </select>
                <Button size="sm" variant="outline" onClick={addEdge}>
                  Link
                </Button>
              </div>
              <p className="text-[11px] text-muted">
                Edges: {edges.map((e) => `${e.source}→${e.target}`).join(", ") || "none"}
              </p>
            </div>

            <div className="space-y-2.5 rounded-xl border border-border bg-surface p-4">
              <div className="flex items-center justify-between">
                <h3 className="text-xs font-semibold uppercase tracking-wider text-muted">
                  Node Inspector
                </h3>
                {selectedNode && (
                  <Button size="sm" variant="ghost" onClick={removeSelectedNode}>
                    <Trash2 className="h-3.5 w-3.5 text-red-500" />
                  </Button>
                )}
              </div>
              {selectedNode ? (
                <div className="space-y-2">
                  <Input
                    value={selectedNode.label}
                    onChange={(e) =>
                      setNodes((prev) =>
                        prev.map((n) =>
                          n.key === selectedNode.key ? { ...n, label: e.target.value } : n,
                        ),
                      )
                    }
                  />
                  <p className="text-[11px] text-muted">
                    Key: {selectedNode.key} · Type: {selectedNode.type}
                  </p>
                </div>
              ) : (
                <p className="text-xs text-muted">Click a node on the canvas to configure it.</p>
              )}
            </div>
          </div>

          {lastExecution && (
            <div className="rounded-xl border border-border bg-surface p-4">
              <h3 className="mb-2 text-xs font-semibold uppercase tracking-wider text-muted">
                Latest Execution — {lastExecution.status}
              </h3>
              <ul className="grid gap-2 sm:grid-cols-3">
                {(lastExecution.nodeExecutions ?? []).map((ne) => (
                  <li key={ne.id} className="rounded-lg border border-border p-2.5 text-xs">
                    <p className="font-semibold text-foreground">{ne.nodeId}</p>
                    <p className="text-[11px] text-muted">
                      {ne.nodeType} · {ne.status}
                    </p>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
