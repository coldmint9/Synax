import { normalizeUsage } from "../../infrastructure/llm-runtime/usage.js";
import { AgentRuntimeError } from "./runtime-errors.js";
import { makeRuntimeId, nowIso } from "./runtime-ids.js";
import { agentRuntimeStore } from "./session-store.js";

interface AuxiliaryUsage {
  id: string;
  sessionId: string;
  runId: string | null;
  purpose: string;
  startedAt: string;
  completedAt: string | null;
  usage: unknown;
}

export function startAuxUsage(sessionId: string, purpose: string, runId?: string | null): string {
  const id = `${makeRuntimeId('aux')}:${Buffer.from(sessionId).toString('base64url')}`;
  agentRuntimeStore.saveRecord('aux_usage', {
    id, sessionId, runId: runId ?? null, purpose, startedAt: nowIso(), completedAt: null, usage: null,
  });
  return id;
}

export function finishAuxUsage(id: string, usage?: unknown): void {
  const existing = agentRuntimeStore.getRecord<AuxiliaryUsage>('aux_usage', id);
  if (!existing) throw new AgentRuntimeError('Auxiliary usage was not loaded.', 'NOT_FOUND', 404);
  const normalized = normalizeUsage(usage);
  if (existing.completedAt && existing.usage && !normalized) return;
  const completed = {
    ...existing,
    completedAt: nowIso(),
    usage: normalized ?? null,
  };
  agentRuntimeStore.saveRecord('aux_usage', completed);
}
