import { Link } from "react-router";
import { AlertTriangle, Cpu, ShieldBan, Sparkles, Wrench, Eye, Brain } from "lucide-react";
import type { ModelCatalogItem, ProviderSlug } from "@/lib/types";
import { Badge } from "@/components/ui/Badge";

export interface SelectedModelConfig {
  readonly mode: "manual" | "auto";
  readonly provider?: ProviderSlug;
  readonly model?: string;
  readonly strategy: "balanced" | "cost" | "latency";
}

interface ModelSelectorProps {
  readonly models: readonly ModelCatalogItem[];
  readonly value: SelectedModelConfig;
  readonly onChange: (next: SelectedModelConfig) => void;
  readonly disabled?: boolean;
}

export function ModelSelector({ models, value, onChange, disabled }: ModelSelectorProps) {
  const readyModels = models.filter(
    (m) => m.configuredInWorkspace && !m.blockedByOrg && m.providerHealthy && m.modelHealthy,
  );
  const selectedItem =
    value.mode === "manual"
      ? models.find((m) => m.provider === value.provider && m.modelId === value.model)
      : null;

  return (
    <div className="flex flex-wrap items-center gap-2">
      <div className="inline-flex rounded-lg border border-border bg-surface-muted/60 p-0.5 text-xs">
        <button
          type="button"
          disabled={disabled}
          onClick={() =>
            onChange({
              ...value,
              mode: "auto",
            })
          }
          className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 font-medium transition-colors cursor-pointer ${
            value.mode === "auto"
              ? "bg-surface text-foreground shadow-xs"
              : "text-muted hover:text-foreground"
          }`}
        >
          <Sparkles className="h-3 w-3 text-accent" />
          Auto
        </button>
        <button
          type="button"
          disabled={disabled}
          onClick={() => {
            const fallback = readyModels[0] ?? models[0];
            onChange({
              mode: "manual",
              strategy: value.strategy,
              ...(value.provider ? { provider: value.provider } : fallback ? { provider: fallback.provider } : {}),
              ...(value.model ? { model: value.model } : fallback ? { model: fallback.modelId } : {}),
            });
          }}
          className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 font-medium transition-colors cursor-pointer ${
            value.mode === "manual"
              ? "bg-surface text-foreground shadow-xs"
              : "text-muted hover:text-foreground"
          }`}
        >
          <Cpu className="h-3 w-3" />
          Manual
        </button>
      </div>

      {value.mode === "auto" ? (
        <div className="flex items-center gap-2">
          <select
            aria-label="Routing strategy"
            disabled={disabled}
            value={value.strategy}
            onChange={(e) =>
              onChange({
                ...value,
                mode: "auto",
                strategy: e.target.value as "balanced" | "cost" | "latency",
              })
            }
            className="h-8 rounded-lg border border-border bg-surface px-2.5 text-xs text-foreground"
          >
            <option value="balanced">Balanced (Quality &amp; Speed)</option>
            <option value="cost">Lowest Cost</option>
            <option value="latency">Lowest Latency</option>
          </select>
          <Badge variant={readyModels.length > 0 ? "success" : "warning"}>
            {readyModels.length} ready {readyModels.length === 1 ? "model" : "models"}
          </Badge>
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          <select
            aria-label="Select model"
            disabled={disabled}
            value={value.provider && value.model ? `${value.provider}:${value.model}` : ""}
            onChange={(e) => {
              const [provider, ...rest] = e.target.value.split(":");
              const model = rest.join(":");
              if (provider && model) {
                onChange({
                  mode: "manual",
                  provider: provider as ProviderSlug,
                  model,
                  strategy: value.strategy,
                });
              }
            }}
            className="h-8 max-w-[290px] rounded-lg border border-border bg-surface px-2.5 text-xs text-foreground"
          >
            {models.length === 0 && <option value="">Loading workspace catalog...</option>}
            {models.map((m) => {
              const usable = m.configuredInWorkspace && !m.blockedByOrg;
              const statusSuffix = m.blockedByOrg
                ? " [Blocked by Org]"
                : !m.configuredInWorkspace
                  ? " [Key Needed]"
                  : !m.providerHealthy || !m.modelHealthy
                    ? " [Circuit Degraded]"
                    : "";
              return (
                <option
                  key={`${m.provider}:${m.modelId}`}
                  value={`${m.provider}:${m.modelId}`}
                  disabled={!usable}
                >
                  {m.provider} · {m.displayName}
                  {statusSuffix}
                </option>
              );
            })}
          </select>

          {selectedItem && (
            <div className="hidden items-center gap-1 sm:flex">
              {selectedItem.capabilities.reasoning && (
                <Badge title="Supports Reasoning">
                  <Brain className="h-3 w-3" /> Reasoning
                </Badge>
              )}
              {selectedItem.capabilities.tools && (
                <Badge title="Supports Tool Calling">
                  <Wrench className="h-3 w-3" /> Tools
                </Badge>
              )}
              {selectedItem.capabilities.vision && (
                <Badge title="Supports Vision">
                  <Eye className="h-3 w-3" /> Vision
                </Badge>
              )}
              {selectedItem.blockedByOrg && (
                <Badge variant="destructive">
                  <ShieldBan className="h-3 w-3" /> Blocked
                </Badge>
              )}
              {!selectedItem.configuredInWorkspace && (
                <Link
                  to="/models"
                  className="inline-flex items-center gap-1 text-xs font-medium text-warning hover:underline"
                >
                  <AlertTriangle className="h-3 w-3" /> Add API Key
                </Link>
              )}
            </div>
          )}
        </div>
      )}

      {readyModels.length === 0 && (
        <Link
          to="/models"
          className="text-xs font-medium text-accent underline underline-offset-2"
        >
          Configure provider key in Model Hub
        </Link>
      )}
    </div>
  );
}
