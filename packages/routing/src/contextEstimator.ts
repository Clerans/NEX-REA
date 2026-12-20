import { appError } from "@nexvision/shared";

export interface ContextEstimateInput {
  readonly systemPrompt?: string;
  readonly historyTexts?: readonly string[];
  readonly userInput?: string;
  readonly toolDefinitionsJson?: string;
  readonly retrievedExcerpts?: readonly string[];
  readonly expectedOutputTokens?: number;
}

export interface ContextEstimateResult {
  readonly systemTokens: number;
  readonly historyTokens: number;
  readonly userInputTokens: number;
  readonly toolTokens: number;
  readonly retrievedTokens: number;
  readonly expectedOutputTokens: number;
  readonly totalInputTokens: number;
  readonly totalRequiredTokens: number;
}

const estimateTextTokens = (text: string | undefined): number => {
  if (!text || text.length === 0) return 0;
  // Conservative ~3.5 chars/token + 4 framing tokens
  return Math.ceil(text.length / 3.5) + 4;
};

export const estimateContextTokens = (input: ContextEstimateInput): ContextEstimateResult => {
  const systemTokens = estimateTextTokens(input.systemPrompt);
  const historyTokens = (input.historyTexts ?? []).reduce(
    (sum, t) => sum + estimateTextTokens(t),
    0,
  );
  const userInputTokens = estimateTextTokens(input.userInput);
  const toolTokens = estimateTextTokens(input.toolDefinitionsJson);
  const retrievedTokens = (input.retrievedExcerpts ?? []).reduce(
    (sum, t) => sum + estimateTextTokens(t),
    0,
  );
  const expectedOutputTokens = Math.max(256, input.expectedOutputTokens ?? 1024);
  const totalInputTokens =
    systemTokens + historyTokens + userInputTokens + toolTokens + retrievedTokens;

  return {
    systemTokens,
    historyTokens,
    userInputTokens,
    toolTokens,
    retrievedTokens,
    expectedOutputTokens,
    totalInputTokens,
    totalRequiredTokens: totalInputTokens + expectedOutputTokens,
  };
};

export const checkContextWindow = (params: {
  readonly estimate: ContextEstimateResult;
  readonly inputContextLimit: number | null;
  readonly maxOutputTokens: number | null;
}): {
  readonly fits: boolean;
  readonly overflowTokens: number;
  readonly reason?: string;
} => {
  if (params.inputContextLimit !== null && params.estimate.totalInputTokens > params.inputContextLimit) {
    const overflow = params.estimate.totalInputTokens - params.inputContextLimit;
    return {
      fits: false,
      overflowTokens: overflow,
      reason: `Estimated input tokens (${params.estimate.totalInputTokens}) exceed model context limit (${params.inputContextLimit}).`,
    };
  }
  if (params.maxOutputTokens !== null && params.estimate.expectedOutputTokens > params.maxOutputTokens) {
    return {
      fits: false,
      overflowTokens: params.estimate.expectedOutputTokens - params.maxOutputTokens,
      reason: `Expected output tokens (${params.estimate.expectedOutputTokens}) exceed model maxOutputTokens (${params.maxOutputTokens}).`,
    };
  }
  return { fits: true, overflowTokens: 0 };
};

/**
 * Controlled context reduction that NEVER strips mandatory system prompts,
 * user input, or tool definitions. Reduces retrieved excerpts first, then oldest history.
 */
export const reduceContextToFit = (params: {
  readonly systemPrompt?: string;
  readonly userInput: string;
  readonly toolDefinitionsJson?: string;
  readonly historyTexts: readonly string[];
  readonly retrievedExcerpts: readonly string[];
  readonly maxInputTokens: number;
}): {
  readonly historyTexts: readonly string[];
  readonly retrievedExcerpts: readonly string[];
  readonly droppedHistoryCount: number;
  readonly droppedRetrievedCount: number;
  readonly resultingInputTokens: number;
} => {
  const mandatoryTokens =
    estimateTextTokens(params.systemPrompt) +
    estimateTextTokens(params.userInput) +
    estimateTextTokens(params.toolDefinitionsJson);

  if (mandatoryTokens > params.maxInputTokens) {
    throw appError(
      "VALIDATION_ERROR",
      `Mandatory instructions and user input (${mandatoryTokens} tokens) exceed model context window (${params.maxInputTokens}).`,
      400,
    );
  }

  let retrieved = [...params.retrievedExcerpts];
  let history = [...params.historyTexts];
  let droppedRetrievedCount = 0;
  let droppedHistoryCount = 0;

  const currentTotal = () =>
    mandatoryTokens +
    retrieved.reduce((s, t) => s + estimateTextTokens(t), 0) +
    history.reduce((s, t) => s + estimateTextTokens(t), 0);

  while (currentTotal() > params.maxInputTokens && retrieved.length > 0) {
    retrieved.pop();
    droppedRetrievedCount += 1;
  }

  while (currentTotal() > params.maxInputTokens && history.length > 0) {
    history.shift();
    droppedHistoryCount += 1;
  }

  return {
    historyTexts: history,
    retrievedExcerpts: retrieved,
    droppedHistoryCount,
    droppedRetrievedCount,
    resultingInputTokens: currentTotal(),
  };
};
