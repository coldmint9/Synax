import { describe, expect, it } from "vitest";
import type { AgentRuntimeStore } from "../session-store.js";
import { runAccountScopes } from "../prompt-account-scope.js";

function fakeStore(session: Record<string, unknown>) {
  const state = { session };
  const store = {
    getSession: () => state.session,
    updateSessionMetadata: (_id: string, patch: Record<string, unknown>) => {
      state.session = {
        ...state.session,
        sessionMetadata: { ...(state.session.sessionMetadata as Record<string, unknown>) ?? {}, ...patch },
      };
      return state.session;
    },
  } as unknown as AgentRuntimeStore;
  return { store, state };
}

describe("run account scopes", () => {
  it("keeps one answer for the whole run even when presence changes between steps", () => {
    const { store } = fakeStore({ activeRunId: "run-1", sessionMetadata: {} });
    const samples: Array<readonly string[]> = [];
    const sample = () => {
      
      samples.push(samples.length === 0 ? [] : ["enterprise"]);
      return samples[samples.length - 1];
    };

    expect(runAccountScopes(store, "session-1", sample)).toEqual([]);
    expect(runAccountScopes(store, "session-1", sample)).toEqual([]);
    expect(samples).toHaveLength(1);
  });

  it("re-reads the scope for the next run", () => {
    const { store, state } = fakeStore({
      activeRunId: "run-1",
      sessionMetadata: {},
    });
    expect(runAccountScopes(store, "session-1", () => [])).toEqual([]);

    state.session = { ...state.session, activeRunId: "run-2" };
    expect(runAccountScopes(store, "session-1", () => ["enterprise"])).toEqual([
      "enterprise",
    ]);
  });

  it("ignores a snapshot that belongs to another run", () => {
    const { store } = fakeStore({
      activeRunId: "run-2",
      sessionMetadata: { accountScope: { runId: "run-1", accounts: ["enterprise"] } },
    });
    expect(runAccountScopes(store, "session-1", () => [])).toEqual([]);
  });
});
