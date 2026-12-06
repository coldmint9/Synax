import type * as Memory from "../../../../packages/memory/src/contracts";
import { z } from "zod/v4";
import { flowBackgroundChangeSchema } from "../../../../packages/contracts/flow-background";
import type { BackgroundChange, BackgroundEntry, BackgroundListResult, BackgroundProposal } from "../../../../packages/memory/src/background-contracts";
import { apiFetch } from "./origin";
import { createAppError, handleError } from "../../shared/lib/errors";
import { isAbortError } from "../../shared/lib/appError";

const BASE = "/api/memory";

export type {
  MemoryKind,
  MemoryStatus,
  MemoryScope,
  MemoryFacet,
  CorrectionSeverity,
  CorrectionCause,
  CorrectionEnforcement,
  CorrectionStatus,
  CorrectionRootCause,
  CorrectionTrigger,
  MemoryOriginSource,
  GuardRule,
  MemoryStats,
} from "../../../../packages/memory/src/contracts";
import type { CorrectionItem, GuardItem } from "../../../../packages/memory/src/http-contracts";
export type { CorrectionItem, GuardItem } from "../../../../packages/memory/src/http-contracts";

export interface CorrectionEvidence extends Omit<Memory.CorrectionEvidence, "toolCallId"> {
  toolCallId?: string | null;
}

export interface CorrectionDetail extends Omit<Memory.CorrectionDetail, "remedy" | "evidence"> {
  remedy?: string | null;
  evidence?: CorrectionEvidence | null;
}

export interface MemoryOrigin extends Omit<Memory.MemoryOrigin, "toolCallId"> {
  toolCallId?: string | null;
}

export interface MemoryRecord extends Omit<Memory.MemoryRecord,
  "schema" | "stats" | "origin" | "correction" | "key" | "supersedes" | "seenIn"
> {
  schema?: 1;
  stats?: Memory.MemoryStats;
  origin: MemoryOrigin;
  correction?: CorrectionDetail;
}

export interface ContextSection extends Omit<Memory.ContextSection, "id"> {
  id: string;
}





export type MemoryEnvelope<T> = { enabled: true; value: T } | { enabled: false };

export interface MemoryPatch {
  title?: string;
  content?: string;
  tags?: string[];
  confidence?: number;
  status?: Memory.MemoryStatus;
  expiresAt?: string | null;
  
  pinned?: boolean;
}

export interface MemoryCreateInput {
  projectId: string;
  kind: Memory.MemoryKind;
  title: string;
  content: string;
  tags?: string[];
  confidence?: number;
}

export interface ProfileQuery {
  scope: Memory.MemoryScope;
  projectId?: string;
  subjectId?: string;
}

export interface CorrectionsQuery {
  projectId?: string;
  scope?: Memory.MemoryScope;
  subjectId?: string;
  status?: Memory.CorrectionStatus | "any";
  limit?: number;
}

type QueryValue = string | number | undefined;

interface RequestOptions {
  method?: "GET" | "POST" | "PATCH" | "DELETE";
  body?: unknown;
  signal?: AbortSignal;
  silent?: boolean;
}

function withQuery(params: Record<string, QueryValue>): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== "") search.set(key, String(value));
  }
  const query = search.toString();
  return query ? `?${query}` : "";
}

async function request<T>(
  path: string,
  options: RequestOptions = {},
  schema?: z.ZodType<T>,
): Promise<MemoryEnvelope<T>> {
  const { method = "GET", body, signal, silent } = options;
  const reportFailure = !silent && method !== "GET";

  let response: Response;
  try {
    response = await apiFetch(`${BASE}${path}`, {
      method,
      signal,
      headers: { "Content-Type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  } catch (error) {
    if (signal?.aborted || isAbortError(error)) throw error;
    if (reportFailure) handleError(error);
    throw error;
  }

  const payload = (await response.json().catch(() => null)) as unknown;
  if (response.ok) return { enabled: true, value: schema ? schema.parse(payload) : payload as T };

  const record = (payload ?? {}) as {
    enabled?: boolean;
    error?: string;
    code?: string;
  };
  
  if (response.status === 404 && record.enabled === false) return { enabled: false };

  const error = createAppError(
    record.error ?? `请求失败 (${response.status})`,
    response.status,
    record.code,
  );
  if (reportFailure) handleError(error);
  throw error;
}

const backgroundContent = z.object({
  title: z.string(),
  gist: z.string(),
  body: z.string(),
  reviewAfter: z.string().optional(),
});
const backgroundListItem = backgroundContent.omit({ body: true }).extend({
  id: z.string(),
  projectId: z.string(),
  revision: z.number(),
  updatedAt: z.string(),
  needsReview: z.boolean(),
});
const memberSource = z.object({
  kind: z.literal("member"),
  agentId: z.string(),
  channelId: z.string(),
  seq: z.number(),
  messageId: z.string(),
});
const entry = backgroundListItem.extend({
  body: z.string(),
  publishedBy: z.string(),
  source: z.discriminatedUnion("kind", [z.object({ kind: z.literal("user") }), memberSource]),
}) satisfies z.ZodType<BackgroundEntry>;
const proposal = z.object({
  id: z.string(),
  projectId: z.string(),
  change: flowBackgroundChangeSchema,
  source: memberSource,
  requestId: z.string(),
  createdAt: z.string(),
  status: z.literal("pending"),
}) satisfies z.ZodType<BackgroundProposal>;
const backgroundList = z.object({
  items: z.array(backgroundListItem),
  total: z.number(),
}) satisfies z.ZodType<BackgroundListResult>;

function backgroundPath(projectId: string) {
  return `/background/${encodeURIComponent(projectId)}`;
}

export const memoryApi = {
  background: {
    list: (projectId: string) => request(backgroundPath(projectId), {}, backgroundList),
    pending: (projectId: string) =>
      request(`${backgroundPath(projectId)}/pending`, {}, z.object({ items: z.array(proposal) })),
    entry: ({ projectId, entryId }: { projectId: string; entryId: string }) =>
      request(
        `${backgroundPath(projectId)}/entries/${encodeURIComponent(entryId)}`,
        {},
        z.object({ entry }),
      ),
    apply: ({ projectId, change }: { projectId: string; change: BackgroundChange }) =>
      request(`${backgroundPath(projectId)}/changes`, { method: "POST", body: change, silent: true }),
    review: ({ projectId, proposalId, decision }: {
      projectId: string;
      proposalId: string;
      decision: "approve" | "reject";
    }) =>
      request(`${backgroundPath(projectId)}/proposals/${encodeURIComponent(proposalId)}/review`, {
        method: "POST",
        body: { decision },
        silent: true,
      }),
  },

  
  profile: (query: ProfileQuery) =>
    request<{ scope: Memory.MemoryScope; section: ContextSection | null }>(
      `/profile${withQuery({
        scope: query.scope,
        projectId: query.projectId,
        subjectId: query.subjectId,
      })}`,
    ),

  
  guards: (query: { projectId: string; subjectId?: string }) =>
    request<{ guards: GuardItem[] }>(
      `/guards${withQuery({ projectId: query.projectId, subjectId: query.subjectId })}`,
    ),

  
  corrections: (query: CorrectionsQuery = {}) =>
    request<{ items: CorrectionItem[] }>(
      `/corrections${withQuery({
        projectId: query.projectId,
        scope: query.scope,
        subjectId: query.subjectId,
        status: query.status,
        limit: query.limit,
      })}`,
    ),

  list: (query: {
    projectId: string;
    kind?: Memory.MemoryKind;
    status?: Memory.MemoryStatus;
    limit?: number;
    offset?: number;
  }) =>
    request<{ items: MemoryRecord[]; total: number }>(
      withQuery({
        projectId: query.projectId,
        kind: query.kind,
        status: query.status,
        limit: query.limit,
        offset: query.offset,
      }),
    ),

  
  get: (id: string) => request<MemoryRecord>(`/${encodeURIComponent(id)}`),

  create: (input: MemoryCreateInput) =>
    request<{ status: string; reason?: string; record?: MemoryRecord }>("", {
      method: "POST",
      body: input,
    }),

  patch: (id: string, patch: MemoryPatch) =>
    request<MemoryRecord>(`/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: patch,
    }),

  remove: (id: string) =>
    request<{ ok: boolean }>(`/${encodeURIComponent(id)}`, { method: "DELETE" }),

  feedback: (id: string, accepted: boolean) =>
    request<MemoryRecord>(`/${encodeURIComponent(id)}/feedback`, {
      method: "POST",
      body: { accepted },
    }),

  
  exception: (id: string) =>
    request<{ item: CorrectionItem }>(`/${encodeURIComponent(id)}/exception`, {
      method: "POST",
    }),

  
  resolve: (id: string) =>
    request<{ item: CorrectionItem }>(`/${encodeURIComponent(id)}/resolve`, {
      method: "POST",
    }),
};
