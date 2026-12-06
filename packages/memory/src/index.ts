export { CONTEXT_SECTION_IDS, MEMORY_FACETS } from './contracts.js';
export type {
  ContextContribution,
  ContextContributionInput,
  ContextContributor,
  ContextSection,
  ContextSectionId,
  CorrectionCause,
  CorrectionDetail,
  CorrectionEnforcement,
  CorrectionInput,
  CorrectionSeverity,
  CorrectionStatus,
  GuardSpec,
  MemoryFacet,
  MemoryHit,
  MemoryInjectionPlan,
  MemoryKind,
  MemoryOrigin,
  MemoryOriginSource,
  MemoryQuery,
  MemoryRecord,
  MemoryScope,
  MemoryStats,
  MemoryStatus,
  MemoryWriteCandidate,
  MemoryWriteRejection,
  MemoryWriteResult,
} from './contracts.js';

export {
  DEFAULT_MEMORY_CONFIG,
  approximateTokens,
  silentLogger,
  systemClock,
} from './ports.js';
export type {
  Clock,
  MemoryHostConfig,
  MemoryLogger,
  MemoryMode,
  TokenCounter,
} from './ports.js';

export {
  MEMORY_RANKING_ALGORITHM,
  isMemoryVisible,
  normalizeSearchText,
  rankSubstring,
  tokenizeQuery,
} from './ranking.js';
export type { MemoryRankingOptions } from './ranking.js';

export { tokenizeForIndex } from './tokens.js';

export {
  BM25_B,
  BM25_DECAY_HALFLIFE_DAYS,
  BM25_FIELD_WEIGHTS,
  BM25_K1,
  BM25_FOCUS_BOOST,
  BM25_RANKING_ALGORITHM,
  buildMemoryIndex,
  rankBm25,
} from './ranking-bm25.js';
export type { Bm25RankingOptions, MemorySearchIndex } from './ranking-bm25.js';

export {
  DISTILLED_MEMORY_MAX_CONTENT_CHARS,
  DISTILLED_MEMORY_MAX_TITLE_CHARS,
  isMemoryRetrievalEligible,
  isMemoryTextQualityEligible,
} from './quality.js';

export { MemoryStore } from './store/jsonl-store.js';
export type { MemoryStoreOptions, OpenResult, Snapshot } from './store/jsonl-store.js';

export {
  inMemoryScope,
  memoryScopeOf,
  memorySubjectOf,
  sameMemoryOwner,
} from './scope.js';
export type { MemoryScopeFilter, MemoryScopeOwner } from './scope.js';

export {
  PROJECTION_ITEM_CHARS,
  PROJECTION_MIN_CONFIDENCE,
  collapseLine,
  compareProjectionRecords,
  isProjectionEligible,
  renderProjection,
  renderSection,
} from './projection.js';
export type {
  ProjectionEntry,
  ProjectionInput,
  RenderedProjection,
} from './projection.js';

export {
  FACET_MAX_ITEMS,
  PROJECT_BRIEF_BUDGET_TOKENS,
  PROJECT_BRIEF_FACETS,
  PROJECT_BRIEF_LABEL,
  PROJECT_BRIEF_SECTION_ID,
  USER_PROFILE_BUDGET_TOKENS,
  USER_PROFILE_FACETS,
  USER_PROFILE_LABEL,
  USER_PROFILE_SECTION_ID,
  orderByFacet,
  projectProjectBrief,
  projectUserProfile,
} from './profile.js';
export type { ProfileProjectionInput } from './profile.js';

export {
  GUARD_STATEMENT_CHARS,
  MEMORY_GUARDS_BUDGET_TOKENS,
  MEMORY_GUARDS_LABEL,
  MEMORY_GUARDS_SECTION_ID,
  guardSpecs,
  isActiveCorrection,
  projectGuards,
} from './guards.js';
export type { CorrectionRecord, GuardsProjectionInput } from './guards.js';

export {
  DEFAULT_INJECTION_BUDGET,
  DEFAULT_ITEM_CHARS,
  MEMORY_INJECTION_TOKEN_CAP,
  MEMORY_STANDING_BUDGET_TOKENS,
  PROJECT_MEMORY_LABEL,
  PROJECT_MEMORY_SECTION_ID,
  MemoryService,
} from './service.js';
export { classifyMemory } from './classification.js';
export {
  LEGACY_PREFERENCE_FACET,
  planLegacyPreferenceReclassification,
} from './migration.js';
export type { LegacyPreferenceReclassification } from './migration.js';
export type { MemoryClassification } from './classification.js';
export type {
  CorrectionListFilter,
  InjectionPlanResult,
  MemoryServiceOptions,
} from './service.js';

export {
  EVICT_TO,
  MAX_ACTIVE_PER_PROJECT,
  MAX_CONTENT_CHARS,
  MAX_REMEDY_CHARS,
  combineConfidence,
  decideMerge,
  enforcementRank,
  evictionScore,
  evictionVictims,
  memoryKey,
  mergeCorrection,
  rejectionOf,
  severityRank,
  stricterEnforcement,
  stricterSeverity,
} from './write.js';
export type { MergeDecision } from './write.js';

export { createMemoryContributor } from './contributor.js';
export type { MemoryContributorHandle } from './contributor.js';

export { BackgroundError } from './background-contracts.js';
export type {
  BackgroundChange,
  BackgroundContent,
  BackgroundEntry,
  BackgroundListItem,
  BackgroundListOptions,
  BackgroundListResult,
  BackgroundMemberSource,
  BackgroundProposal,
  BackgroundService,
  BackgroundSource,
} from './background-contracts.js';
export { createBackgroundService } from './background-service.js';
export { createBackgroundFileStore } from './store/background-file-store.js';
