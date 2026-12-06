
export interface ContextCompactionPolicy {
  keepRecentSteps: number;
  memoryTokenBudget: number;
  
  expectedRemainingRequests?: number;
  pricing?: {
    
    cachedInputPerMillion: number;
    cacheWritePerMillion: number;
    
    summaryCost: number;
    retrievalCost: number;
  };
}

export interface ContextWatermarks {
  hard: number;
  budget: number;
  prepare: number;
  high: number;
  low: number;
  minReclaim: number;
  
  safety: number;
}

export interface ContextCompactionDecision {
  action: "keep" | "commit" | "blocked";
  reason: string;
  urgent: boolean;
  reclaimedTokens: number;
  economics: {
    
    known: boolean;
    
    assumption: "warm-cache";
    
    breakEvenRequests: number | null;
    affectedBeforeTokens: number;
    affectedAfterTokens: number | null;
    
    rewriteCost: number | null;
    
    oneTimeCost: number | null;
    savingsPerRequest: number | null;
    expectedNetSavings: number | null;
  };
}

const DEFAULT_POLICY: Readonly<ContextCompactionPolicy> = Object.freeze({
  keepRecentSteps: 2,
  memoryTokenBudget: 6_000,
});

function object(value: unknown, name: string): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new TypeError(`${name} must be an object`);
  }
  return value as Record<string, unknown>;
}

function nonnegative(value: unknown, name: string): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    throw new RangeError(`${name} must be a finite nonnegative number`);
  }
  return value;
}

function count(value: unknown, name: string, minimum = 0): number {
  const result = nonnegative(value, name);
  if (!Number.isSafeInteger(result) || result < minimum) {
    throw new RangeError(`${name} must be a safe integer >= ${minimum}`);
  }
  return result;
}







export function resolveContextCompactionPolicy(
  value?: unknown,
): ContextCompactionPolicy {
  const supplied =
    value === undefined ? {} : object(value, "contextCompactionPolicy");
  const field = (key: keyof ContextCompactionPolicy) =>
    supplied[key] === undefined ? DEFAULT_POLICY[key] : supplied[key];
  const policy: ContextCompactionPolicy = {
    keepRecentSteps: count(field("keepRecentSteps"), "keepRecentSteps"),
    memoryTokenBudget: count(
      field("memoryTokenBudget"),
      "memoryTokenBudget",
      1,
    ),
  };
  if (supplied.expectedRemainingRequests !== undefined) {
    policy.expectedRemainingRequests = nonnegative(
      supplied.expectedRemainingRequests,
      "expectedRemainingRequests",
    );
  }
  if (supplied.pricing !== undefined) {
    const pricing = object(supplied.pricing, "pricing");
    policy.pricing = {
      cachedInputPerMillion: nonnegative(
        pricing.cachedInputPerMillion,
        "pricing.cachedInputPerMillion",
      ),
      cacheWritePerMillion: nonnegative(
        pricing.cacheWritePerMillion,
        "pricing.cacheWritePerMillion",
      ),
      summaryCost: nonnegative(pricing.summaryCost, "pricing.summaryCost"),
      retrievalCost: nonnegative(
        pricing.retrievalCost,
        "pricing.retrievalCost",
      ),
    };
  }
  return policy;
}







export function contextWatermarks(
  _policy: ContextCompactionPolicy,
  contextLimit: number,
  outputReserve: number,
  _growthP95?: number,
): ContextWatermarks {
  count(contextLimit, "contextLimit");
  count(outputReserve, "outputReserve");
  const hard = Math.max(0, contextLimit - outputReserve);
  return {
    hard,
    budget: hard,
    prepare: hard,
    high: hard,
    low: hard,
    minReclaim: 0,
    safety: 0,
  };
}










function economicsFor(
  policy: ContextCompactionPolicy,
  currentTokens: number,
  candidateTokens: number | undefined,
  stablePrefixTokens: number,
): ContextCompactionDecision["economics"] {
  const affectedBeforeTokens = Math.max(0, currentTokens - stablePrefixTokens);
  const affectedAfterTokens =
    candidateTokens === undefined
      ? null
      : Math.max(0, candidateTokens - stablePrefixTokens);
  const unknown: ContextCompactionDecision["economics"] = {
    known: false,
    assumption: "warm-cache",
    breakEvenRequests: null,
    affectedBeforeTokens,
    affectedAfterTokens,
    rewriteCost: null,
    oneTimeCost: null,
    savingsPerRequest: null,
    expectedNetSavings: null,
  };
  const { pricing, expectedRemainingRequests } = policy;
  if (
    !pricing ||
    expectedRemainingRequests === undefined ||
    affectedAfterTokens === null
  )
    return unknown;

  const rewriteCost =
    (affectedAfterTokens / 1_000_000) * pricing.cacheWritePerMillion;
  const rebuildPremium =
    (affectedAfterTokens / 1_000_000) *
    Math.max(0, pricing.cacheWritePerMillion - pricing.cachedInputPerMillion);
  const oneTimeCost =
    rebuildPremium + pricing.summaryCost + pricing.retrievalCost;
  const savingsPerRequest =
    ((affectedBeforeTokens - affectedAfterTokens) / 1_000_000) *
    pricing.cachedInputPerMillion;
  const expectedNetSavings =
    savingsPerRequest * expectedRemainingRequests - oneTimeCost;
  const breakEvenRequests =
    savingsPerRequest > 0 ? oneTimeCost / savingsPerRequest : null;
  
  if (
    ![rewriteCost, oneTimeCost, savingsPerRequest, expectedNetSavings].every(
      Number.isFinite,
    ) ||
    (breakEvenRequests !== null && !Number.isFinite(breakEvenRequests))
  )
    return unknown;
  return {
    known: true,
    assumption: "warm-cache",
    breakEvenRequests,
    affectedBeforeTokens,
    affectedAfterTokens,
    rewriteCost,
    oneTimeCost,
    savingsPerRequest,
    expectedNetSavings,
  };
}


export function evaluateContextCompaction(input: {
  policy: ContextCompactionPolicy;
  watermarks: ContextWatermarks;
  currentTokens: number;
  candidateTokens?: number;
  stableRequests: number;
  stablePrefixTokens?: number;
}): ContextCompactionDecision {
  const { policy, watermarks, currentTokens, candidateTokens, stableRequests } =
    input;
  count(currentTokens, "currentTokens");
  count(stableRequests, "stableRequests");
  const stablePrefixTokens = count(
    input.stablePrefixTokens ?? 0,
    "stablePrefixTokens",
  );
  if (candidateTokens !== undefined) count(candidateTokens, "candidateTokens");

  const urgent = currentTokens > watermarks.hard;
  const reclaimedTokens =
    candidateTokens === undefined ? 0 : currentTokens - candidateTokens;
  const economics = economicsFor(
    policy,
    currentTokens,
    candidateTokens,
    stablePrefixTokens,
  );
  const decide = (
    action: ContextCompactionDecision["action"],
    reason: string,
  ): ContextCompactionDecision => ({
    action,
    reason,
    urgent,
    reclaimedTokens,
    economics,
  });

  if (!urgent) return decide("keep", "within-hard-window");
  if (candidateTokens === undefined)
    return decide("blocked", "candidate-required");
  if (candidateTokens > watermarks.hard)
    return decide("blocked", "candidate-exceeds-hard");
  if (reclaimedTokens <= 0) return decide("blocked", "no-positive-reclaim");
  
  return decide("commit", "hard-pressure");
}













export const CONTEXT_AUTO_COMPACTION_WATERMARK = 0.8;


export function contextAutoCompactionWatermark(inputBudget: number): number {
  return Math.floor(
    count(inputBudget, "inputBudget") * CONTEXT_AUTO_COMPACTION_WATERMARK,
  );
}





export const CONTEXT_TOKEN_ESTIMATE_SCALE_MAX = 3;















export function contextTokenEstimateScale(input: {
  estimatedTokens?: number | null;
  providerTokens?: number | null;
}): number {
  const estimated = input.estimatedTokens;
  const provider = input.providerTokens;
  if (typeof estimated !== "number" || !Number.isFinite(estimated) || estimated <= 0)
    return 1;
  if (typeof provider !== "number" || !Number.isFinite(provider) || provider <= 0)
    return 1;
  const ratio = provider / estimated;
  if (!Number.isFinite(ratio) || ratio <= 1) return 1;
  return Math.min(ratio, CONTEXT_TOKEN_ESTIMATE_SCALE_MAX);
}


export function shouldCompactContext(input: {
  originalTokens: number;
  inputBudget: number;
  force?: boolean;
  
  tokenScale?: number;
}): boolean {
  count(input.originalTokens, "originalTokens");
  const scale = input.tokenScale;
  const providerTokens = Math.ceil(
    input.originalTokens *
      (typeof scale === "number" && Number.isFinite(scale) && scale > 1 ? scale : 1),
  );
  return (
    Boolean(input.force) ||
    providerTokens > contextAutoCompactionWatermark(input.inputBudget)
  );
}









export const CONTEXT_COMPACTION_MIN_TIMEOUT_MS = 5 * 60_000;
export const CONTEXT_COMPACTION_MAX_TIMEOUT_MS = 20 * 60_000;


export function contextCompactionTimeoutMs(sourceTokens?: number | null): number {
  const tokens =
    typeof sourceTokens === "number" && Number.isFinite(sourceTokens) && sourceTokens > 0
      ? Math.floor(sourceTokens)
      : 0;
  return Math.min(
    CONTEXT_COMPACTION_MAX_TIMEOUT_MS,
    Math.max(
      CONTEXT_COMPACTION_MIN_TIMEOUT_MS,
      Math.ceil(tokens / 2) + 120_000,
    ),
  );
}
