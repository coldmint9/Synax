import type { AgentRuntimeStore } from "./session-store.js";

interface AccountScopeSnapshot {
  runId: string | null;
  accounts: string[];
}











export function runAccountScopes(
  store: AgentRuntimeStore,
  sessionId: string,
  sample: () => readonly string[] = () => [],
): readonly string[] {
  const session = store.getSession(sessionId);
  const runId = session.activeRunId ?? null;
  const saved = session.sessionMetadata?.accountScope as
    | AccountScopeSnapshot
    | undefined;
  if (
    saved &&
    saved.runId === runId &&
    Array.isArray(saved.accounts) &&
    saved.accounts.every((account) => typeof account === "string")
  )
    return saved.accounts;
  const accounts = [...sample()];
  store.updateSessionMetadata(sessionId, {
    accountScope: { runId, accounts },
  });
  return accounts;
}
