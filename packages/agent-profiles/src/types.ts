import type { ToolRiskLevel } from "@nexvision/tools";

export type AgentProfileCategory =
  | "RESEARCH"
  | "ENGINEERING"
  | "ANALYSIS"
  | "DOCUMENTATION"
  | "BUSINESS"
  | "WORKFLOW"
  | "CUSTOM";

export interface AgentProfileContextConfig {
  readonly includeProjectInstructions: boolean;
  readonly includeProjectMemory: boolean;
  readonly maxMemoryItems: number;
  readonly maxDocumentChunks: number;
}

export interface AgentProfileVersionSpec {
  readonly version: number;
  readonly systemInstruction: string;
  readonly defaultProvider: string | null;
  readonly defaultModel: string | null;
  readonly allowedProviders: readonly string[];
  readonly allowedTools: readonly string[];
  readonly allowedMcpServers: readonly string[];
  readonly riskCeiling: ToolRiskLevel;
  readonly maxSteps: number;
  readonly maxToolCalls: number;
  readonly maxInputTokens: number;
  readonly maxOutputTokens: number;
  readonly maxCostPicoUsd: bigint;
  readonly maxRuntimeMs: number;
  readonly contextConfig: AgentProfileContextConfig;
}

export interface AgentProfileDefinition {
  readonly slug: string;
  readonly name: string;
  readonly description: string;
  readonly category: AgentProfileCategory;
  readonly isBuiltin: boolean;
  readonly enabled: boolean;
  readonly spec: AgentProfileVersionSpec;
}
