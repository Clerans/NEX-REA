import type { ProviderSlug } from "@nexvision/providers";
import type { CatalogModelEntry, PrivacyClass } from "./catalog.js";

export type ModelAvailabilityStatus =
  | "AVAILABLE"
  | "DEGRADED"
  | "UNAVAILABLE"
  | "DISABLED"
  | "UNKNOWN";

export type ModelModality = "text" | "image" | "audio" | "video" | "embedding";

export interface NormalizedModelCapability {
  readonly provider: ProviderSlug;
  readonly modelId: string;
  readonly displayName: string;
  readonly availabilityStatus: ModelAvailabilityStatus;
  readonly privacyClass: PrivacyClass;
  readonly inputContextLimit: number | null;
  readonly maxOutputTokens: number | null;
  readonly inputModalities: readonly ModelModality[];
  readonly outputModalities: readonly ModelModality[];
  readonly toolCalling: boolean | null;
  readonly structuredOutput: boolean | null;
  readonly streaming: boolean | null;
  readonly jsonMode: boolean | null;
  readonly vision: boolean | null;
  readonly imageInput: boolean | null;
  readonly audioInput: boolean | null;
  readonly audioOutput: boolean | null;
  readonly videoInput: boolean | null;
  readonly reasoning: boolean | null;
  readonly codingSuitability: number | null; // 0..100 when verified, null if unknown
  readonly longContextSuitability: boolean | null;
  readonly embedding: boolean | null;
  readonly qualityTier: number; // 1 (economy) .. 5 (frontier), 3 default
  readonly metadataVersion: string;
  readonly lastVerifiedAt: string;
}

export interface NormalizedCapabilityRequirements {
  readonly toolCalling?: boolean;
  readonly structuredOutput?: boolean;
  readonly streaming?: boolean;
  readonly jsonMode?: boolean;
  readonly vision?: boolean;
  readonly imageInput?: boolean;
  readonly audioInput?: boolean;
  readonly videoInput?: boolean;
  readonly reasoning?: boolean;
  readonly embedding?: boolean;
  readonly minInputContext?: number;
  readonly minOutputTokens?: number;
}

export const METADATA_VERSION_STAGE4 = "2026-12-v1";

export const DEFAULT_NORMALIZED_CAPABILITIES: readonly NormalizedModelCapability[] = [
  {
    provider: "openai",
    modelId: "gpt-4.1",
    displayName: "GPT-4.1",
    availabilityStatus: "AVAILABLE",
    privacyClass: "direct_cloud",
    inputContextLimit: 1_000_000,
    maxOutputTokens: 32_768,
    inputModalities: ["text", "image"],
    outputModalities: ["text"],
    toolCalling: true,
    structuredOutput: true,
    streaming: true,
    jsonMode: true,
    vision: true,
    imageInput: true,
    audioInput: false,
    audioOutput: false,
    videoInput: false,
    reasoning: false,
    codingSuitability: 92,
    longContextSuitability: true,
    embedding: false,
    qualityTier: 4,
    metadataVersion: METADATA_VERSION_STAGE4,
    lastVerifiedAt: "2026-12-20T00:00:00Z",
  },
  {
    provider: "openai",
    modelId: "gpt-4.1-mini",
    displayName: "GPT-4.1 Mini",
    availabilityStatus: "AVAILABLE",
    privacyClass: "direct_cloud",
    inputContextLimit: 1_000_000,
    maxOutputTokens: 32_768,
    inputModalities: ["text", "image"],
    outputModalities: ["text"],
    toolCalling: true,
    structuredOutput: true,
    streaming: true,
    jsonMode: true,
    vision: true,
    imageInput: true,
    audioInput: false,
    audioOutput: false,
    videoInput: false,
    reasoning: false,
    codingSuitability: 80,
    longContextSuitability: true,
    embedding: false,
    qualityTier: 3,
    metadataVersion: METADATA_VERSION_STAGE4,
    lastVerifiedAt: "2026-12-20T00:00:00Z",
  },
  {
    provider: "anthropic",
    modelId: "claude-sonnet-4-5",
    displayName: "Claude Sonnet 4.5",
    availabilityStatus: "AVAILABLE",
    privacyClass: "direct_cloud",
    inputContextLimit: 200_000,
    maxOutputTokens: 16_384,
    inputModalities: ["text", "image"],
    outputModalities: ["text"],
    toolCalling: true,
    structuredOutput: true,
    streaming: true,
    jsonMode: true,
    vision: true,
    imageInput: true,
    audioInput: false,
    audioOutput: false,
    videoInput: false,
    reasoning: true,
    codingSuitability: 95,
    longContextSuitability: true,
    embedding: false,
    qualityTier: 5,
    metadataVersion: METADATA_VERSION_STAGE4,
    lastVerifiedAt: "2026-12-20T00:00:00Z",
  },
  {
    provider: "anthropic",
    modelId: "claude-haiku-4-5",
    displayName: "Claude Haiku 4.5",
    availabilityStatus: "AVAILABLE",
    privacyClass: "direct_cloud",
    inputContextLimit: 200_000,
    maxOutputTokens: 8_192,
    inputModalities: ["text", "image"],
    outputModalities: ["text"],
    toolCalling: true,
    structuredOutput: true,
    streaming: true,
    jsonMode: true,
    vision: true,
    imageInput: true,
    audioInput: false,
    audioOutput: false,
    videoInput: false,
    reasoning: true,
    codingSuitability: 78,
    longContextSuitability: false,
    embedding: false,
    qualityTier: 3,
    metadataVersion: METADATA_VERSION_STAGE4,
    lastVerifiedAt: "2026-12-20T00:00:00Z",
  },
  {
    provider: "gemini",
    modelId: "gemini-2.5-flash",
    displayName: "Gemini 2.5 Flash",
    availabilityStatus: "AVAILABLE",
    privacyClass: "direct_cloud",
    inputContextLimit: 1_048_576,
    maxOutputTokens: 65_536,
    inputModalities: ["text", "image", "audio", "video"],
    outputModalities: ["text"],
    toolCalling: true,
    structuredOutput: true,
    streaming: true,
    jsonMode: true,
    vision: true,
    imageInput: true,
    audioInput: true,
    audioOutput: false,
    videoInput: true,
    reasoning: true,
    codingSuitability: 82,
    longContextSuitability: true,
    embedding: false,
    qualityTier: 3,
    metadataVersion: METADATA_VERSION_STAGE4,
    lastVerifiedAt: "2026-12-20T00:00:00Z",
  },
  {
    provider: "gemini",
    modelId: "gemini-2.5-pro",
    displayName: "Gemini 2.5 Pro",
    availabilityStatus: "AVAILABLE",
    privacyClass: "direct_cloud",
    inputContextLimit: 1_048_576,
    maxOutputTokens: 65_536,
    inputModalities: ["text", "image", "audio", "video"],
    outputModalities: ["text"],
    toolCalling: true,
    structuredOutput: true,
    streaming: true,
    jsonMode: true,
    vision: true,
    imageInput: true,
    audioInput: true,
    audioOutput: false,
    videoInput: true,
    reasoning: true,
    codingSuitability: 94,
    longContextSuitability: true,
    embedding: false,
    qualityTier: 5,
    metadataVersion: METADATA_VERSION_STAGE4,
    lastVerifiedAt: "2026-12-20T00:00:00Z",
  },
];

/**
 * Converts a legacy CatalogModelEntry into a normalized profile while keeping
 * unverified capabilities strictly `null` (unknown) rather than assuming support.
 */
export const normalizeCatalogEntry = (entry: CatalogModelEntry): NormalizedModelCapability => {
  const known = DEFAULT_NORMALIZED_CAPABILITIES.find(
    (c) => c.provider === entry.provider && c.modelId === entry.modelId,
  );
  if (known) {
    return entry.available ? known : { ...known, availabilityStatus: "UNAVAILABLE" };
  }
  return {
    provider: entry.provider,
    modelId: entry.modelId,
    displayName: entry.displayName,
    availabilityStatus: entry.available ? "AVAILABLE" : "UNKNOWN",
    privacyClass: entry.privacyClass,
    inputContextLimit: entry.capabilities.maxContextTokens ?? null,
    maxOutputTokens: null,
    inputModalities: entry.capabilities.vision ? ["text", "image"] : ["text"],
    outputModalities: ["text"],
    toolCalling: entry.capabilities.tools ?? null,
    structuredOutput: entry.capabilities.jsonMode ?? null,
    streaming: entry.capabilities.streaming ?? null,
    jsonMode: entry.capabilities.jsonMode ?? null,
    vision: entry.capabilities.vision ?? null,
    imageInput: entry.capabilities.vision ?? null,
    audioInput: null,
    audioOutput: null,
    videoInput: null,
    reasoning: entry.capabilities.reasoning ?? null,
    codingSuitability: null,
    longContextSuitability:
      entry.capabilities.maxContextTokens !== undefined &&
      entry.capabilities.maxContextTokens !== null
        ? entry.capabilities.maxContextTokens >= 128_000
        : null,
    embedding: null,
    qualityTier: 3,
    metadataVersion: METADATA_VERSION_STAGE4,
    lastVerifiedAt: "2026-12-20T00:00:00Z",
  };
};

export const evaluateModelCapabilities = (
  cap: NormalizedModelCapability,
  reqs: NormalizedCapabilityRequirements,
): {
  readonly matched: boolean;
  readonly matchedCapabilities: readonly string[];
  readonly failedReasons: readonly string[];
  readonly unknownCapabilities: readonly string[];
} => {
  const matchedCapabilities: string[] = [];
  const failedReasons: string[] = [];
  const unknownCapabilities: string[] = [];

  const checkBool = (label: string, required: boolean | undefined, actual: boolean | null) => {
    if (!required) return;
    if (actual === true) {
      matchedCapabilities.push(label);
    } else if (actual === null) {
      unknownCapabilities.push(label);
      failedReasons.push(`Capability '${label}' is unknown (fail-closed).`);
    } else {
      failedReasons.push(`Capability '${label}' is not supported.`);
    }
  };

  checkBool("toolCalling", reqs.toolCalling, cap.toolCalling);
  checkBool("structuredOutput", reqs.structuredOutput, cap.structuredOutput);
  checkBool("streaming", reqs.streaming, cap.streaming);
  checkBool("jsonMode", reqs.jsonMode, cap.jsonMode);
  checkBool("vision", reqs.vision, cap.vision);
  checkBool("imageInput", reqs.imageInput, cap.imageInput);
  checkBool("audioInput", reqs.audioInput, cap.audioInput);
  checkBool("videoInput", reqs.videoInput, cap.videoInput);
  checkBool("reasoning", reqs.reasoning, cap.reasoning);
  checkBool("embedding", reqs.embedding, cap.embedding);

  if (reqs.minInputContext !== undefined) {
    if (cap.inputContextLimit === null) {
      unknownCapabilities.push("inputContextLimit");
      failedReasons.push("Input context limit is unknown.");
    } else if (cap.inputContextLimit < reqs.minInputContext) {
      failedReasons.push(
        `Input context limit ${cap.inputContextLimit} is below required ${reqs.minInputContext}.`,
      );
    } else {
      matchedCapabilities.push("inputContextLimit");
    }
  }

  if (reqs.minOutputTokens !== undefined && cap.maxOutputTokens !== null) {
    if (cap.maxOutputTokens < reqs.minOutputTokens) {
      failedReasons.push(
        `Max output tokens ${cap.maxOutputTokens} is below required ${reqs.minOutputTokens}.`,
      );
    } else {
      matchedCapabilities.push("maxOutputTokens");
    }
  }

  return {
    matched: failedReasons.length === 0,
    matchedCapabilities,
    failedReasons,
    unknownCapabilities,
  };
};
