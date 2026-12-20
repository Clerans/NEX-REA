import type { NormalizedCapabilityRequirements } from "./capabilities.js";

export type TaskCategory =
  | "GENERAL_CHAT"
  | "REASONING"
  | "CODING"
  | "DEBUGGING"
  | "RESEARCH"
  | "DOCUMENT_ANALYSIS"
  | "DATA_ANALYSIS"
  | "SUMMARIZATION"
  | "WRITING"
  | "TRANSLATION"
  | "MULTIMODAL"
  | "TOOL_ORCHESTRATION"
  | "AGENT_EXECUTION"
  | "STRUCTURED_OUTPUT";

export interface TaskClassificationInput {
  readonly explicitTaskCategory?: TaskCategory;
  readonly agentProfileSlug?: string;
  readonly workflowContext?: boolean;
  readonly hasImages?: boolean;
  readonly hasAudio?: boolean;
  readonly hasVideo?: boolean;
  readonly requiresTools?: boolean;
  readonly requiresStructuredOutput?: boolean;
  readonly requiresReasoning?: boolean;
  readonly estimatedInputTokens?: number;
  readonly promptHint?: string;
}

export interface TaskClassificationResult {
  readonly category: TaskCategory;
  readonly confidence: number;
  readonly reasons: readonly string[];
  readonly inferredRequirements: NormalizedCapabilityRequirements;
}

export const classifyTask = (input: TaskClassificationInput): TaskClassificationResult => {
  const reasons: string[] = [];

  const baseReq: {
    toolCalling?: boolean;
    structuredOutput?: boolean;
    imageInput?: boolean;
    vision?: boolean;
    audioInput?: boolean;
    videoInput?: boolean;
    reasoning?: boolean;
    minInputContext?: number;
  } = {};

  if (input.requiresTools) baseReq.toolCalling = true;
  if (input.requiresStructuredOutput) baseReq.structuredOutput = true;
  if (input.hasImages) {
    baseReq.vision = true;
    baseReq.imageInput = true;
  }
  if (input.hasAudio) baseReq.audioInput = true;
  if (input.hasVideo) baseReq.videoInput = true;
  if (input.requiresReasoning) baseReq.reasoning = true;
  if (input.estimatedInputTokens && input.estimatedInputTokens > 0) {
    baseReq.minInputContext = input.estimatedInputTokens;
  }

  if (input.explicitTaskCategory) {
    reasons.push(`Explicit task category '${input.explicitTaskCategory}' provided.`);
    return { category: input.explicitTaskCategory, confidence: 1.0, reasons, inferredRequirements: baseReq };
  }

  if (input.hasImages || input.hasAudio || input.hasVideo) {
    reasons.push("Multimodal input detected.");
    return { category: "MULTIMODAL", confidence: 0.95, reasons, inferredRequirements: baseReq };
  }

  if (input.requiresStructuredOutput) {
    reasons.push("Structured JSON/schema output requested.");
    return { category: "STRUCTURED_OUTPUT", confidence: 0.92, reasons, inferredRequirements: baseReq };
  }

  if (input.agentProfileSlug) {
    const slug = input.agentProfileSlug.toLowerCase();
    if (slug.includes("software") || slug.includes("coding")) {
      reasons.push(`Agent profile '${slug}' indicates CODING.`);
      return { category: "CODING", confidence: 0.9, reasons, inferredRequirements: baseReq };
    }
    if (slug.includes("research")) {
      reasons.push(`Agent profile '${slug}' indicates RESEARCH.`);
      return { category: "RESEARCH", confidence: 0.9, reasons, inferredRequirements: baseReq };
    }
    if (slug.includes("data")) {
      reasons.push(`Agent profile '${slug}' indicates DATA_ANALYSIS.`);
      return { category: "DATA_ANALYSIS", confidence: 0.9, reasons, inferredRequirements: baseReq };
    }
    if (slug.includes("doc")) {
      reasons.push(`Agent profile '${slug}' indicates DOCUMENT_ANALYSIS.`);
      return { category: "DOCUMENT_ANALYSIS", confidence: 0.85, reasons, inferredRequirements: baseReq };
    }
    reasons.push(`Agent execution context '${slug}'.`);
    return { category: "AGENT_EXECUTION", confidence: 0.85, reasons, inferredRequirements: baseReq };
  }

  if (input.requiresTools) {
    reasons.push("Tool calling required.");
    return { category: "TOOL_ORCHESTRATION", confidence: 0.88, reasons, inferredRequirements: baseReq };
  }

  if (input.requiresReasoning) {
    reasons.push("Explicit reasoning mode requested.");
    return { category: "REASONING", confidence: 0.9, reasons, inferredRequirements: baseReq };
  }

  if (input.estimatedInputTokens && input.estimatedInputTokens >= 32_000) {
    reasons.push(`Large context (${input.estimatedInputTokens} tokens) indicates DOCUMENT_ANALYSIS.`);
    return { category: "DOCUMENT_ANALYSIS", confidence: 0.8, reasons, inferredRequirements: baseReq };
  }

  const hint = (input.promptHint ?? "").toLowerCase();
  if (/\b(debug|stack trace|exception|fix bug|failing test)\b/.test(hint)) {
    reasons.push("Deterministic keyword match: debugging.");
    return { category: "DEBUGGING", confidence: 0.78, reasons, inferredRequirements: baseReq };
  }
  if (/\b(implement|refactor|typescript|python|sql|function|unit test)\b/.test(hint)) {
    reasons.push("Deterministic keyword match: coding.");
    return { category: "CODING", confidence: 0.75, reasons, inferredRequirements: baseReq };
  }
  if (/\b(summarize|tl;dr|summary)\b/.test(hint)) {
    reasons.push("Deterministic keyword match: summarization.");
    return { category: "SUMMARIZATION", confidence: 0.75, reasons, inferredRequirements: baseReq };
  }
  if (/\b(translate|translation)\b/.test(hint)) {
    reasons.push("Deterministic keyword match: translation.");
    return { category: "TRANSLATION", confidence: 0.75, reasons, inferredRequirements: baseReq };
  }

  reasons.push("Defaulting to GENERAL_CHAT.");
  return { category: "GENERAL_CHAT", confidence: 0.65, reasons, inferredRequirements: baseReq };
};
