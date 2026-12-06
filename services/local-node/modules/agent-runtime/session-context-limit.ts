import type { AgentSession } from "./contracts.js";
import { profileService } from "./profile-service.js";
import { resolveGatewaySelection } from "../../infrastructure/llm-runtime/gateway.js";
import { resolveBackendModel } from "./backends/backend-binding.js";
import { logger } from "../../infrastructure/runtime/logger.js";










const positive = (value: unknown): number | null =>
  typeof value === "number" && Number.isFinite(value) && value > 0
    ? value
    : null;

export function modelContextLimit(model: {
  contextLimit?: number | null;
  inputLimit?: number | null;
}): number | null {
  const context = positive(model.contextLimit);
  const input = positive(model.inputLimit ?? context);
  return context !== null && input !== null ? Math.min(context, input) : null;
}

const CACHE_TTL_MS = 15_000;
const cache = new Map<
  string,
  { key: string; at: number; value: number | null }
>();


export function resetSessionContextLimitCache(): void {
  cache.clear();
}










export async function resolveSessionContextLimit(
  session: AgentSession,
): Promise<number | null> {
  let configured: number | null = null;
  try {
    configured = await resolveSessionConfiguredContextLimit(session);
  } catch (err) {
    logger.debug(
      {
        sessionId: session.id,
        err: err instanceof Error ? err.message : String(err),
      },
      "[session-context-limit] provider window unresolved",
    );
  }
  return configured ?? positive(session.sessionMetadata?.contextLimit);
}

export async function resolveSessionConfiguredContextLimit(
  session: AgentSession,
): Promise<number | null> {
  const backend = session.sessionMetadata?.backend as
    | { id?: string }
    | undefined;
  if (backend?.id && backend.id !== "native") return null;
  const engineModel = resolveBackendModel(session.id, {});

  const profile = profileService.tryGet(session.profileId);
  const key = [session.projectId, engineModel ?? "", profile.kind].join("|");
  const cached = cache.get(session.id);
  if (cached && cached.key === key && Date.now() - cached.at < CACHE_TTL_MS) {
    return cached.value;
  }

  let value: number | null = null;
  try {
    const selection = await resolveGatewaySelection({
      projectId: session.projectId,
      purpose: profile.kind,
      model: engineModel ?? undefined,
    });
    value = modelContextLimit(selection.modelDef);
  } catch (err) {
    logger.debug(
      {
        sessionId: session.id,
        err: err instanceof Error ? err.message : String(err),
      },
      "[session-context-limit] provider window unavailable",
    );
    value = null;
  }

  cache.set(session.id, { key, at: Date.now(), value });
  return value;
}
