import { describe, expect, it } from "vitest";
import type { AgentRuntimeStore } from "../session-store.js";
import {
  freezeSystemPrompt,
  systemPromptSignature,
  type SystemPromptInputs,
} from "../system-prompt-freeze.js";

function fakeStore(session: Record<string, unknown> = {}) {
  const state = { session };
  const store = {
    getSession: () => state.session,
    updateSessionMetadata: (_id: string, patch: Record<string, unknown>) => {
      state.session = {
        ...state.session,
        sessionMetadata: {
          ...((state.session.sessionMetadata as Record<string, unknown>) ?? {}),
          ...patch,
        },
      };
      return state.session;
    },
  } as unknown as AgentRuntimeStore;
  return { store, state };
}

const inputs: SystemPromptInputs = {
  profileId: "synax",
  locale: "zh",
  permissionTier: "unrestricted",
  permissionRules: [{ gate: "*", pattern: "*", action: "allow" }],
  availableToolIds: ["file.read", "rg"],
  sections: { rules: "AGENTS.md body", mode: "## Mode\nchat" },
};

describe("system prompt freeze", () => {
  it("composes once and reuses the exact bytes for an unchanged identity", () => {
    const { store } = fakeStore();
    let builds = 0;
    const compose = () => {
      builds += 1;
      return `prompt-${builds}`;
    };

    expect(freezeSystemPrompt(store, "session-1", inputs, compose)).toBe(
      "prompt-1",
    );
    expect(freezeSystemPrompt(store, "session-1", inputs, compose)).toBe(
      "prompt-1",
    );
    expect(builds).toBe(1);
  });

  it("persists the frozen bytes as the session's latest system prompt", () => {
    const { store, state } = fakeStore();
    freezeSystemPrompt(store, "session-1", inputs, () => "stable prompt");
    expect(
      (state.session.sessionMetadata as Record<string, unknown>)
        .latestSystemPrompt,
    ).toBe("stable prompt");
  });

  it("rebuilds when an instruction actually changes", () => {
    const { store } = fakeStore();
    const compose = () => "rebuilt";
    freezeSystemPrompt(store, "session-1", inputs, () => "first");
    expect(
      freezeSystemPrompt(
        store,
        "session-1",
        { ...inputs, sections: { ...inputs.sections, rules: "edited AGENTS.md" } },
        compose,
      ),
    ).toBe("rebuilt");
  });

  it("rebuilds when the mounted tool set changes", () => {
    const { store } = fakeStore();
    freezeSystemPrompt(store, "session-1", inputs, () => "first");
    expect(
      freezeSystemPrompt(
        store,
        "session-1",
        { ...inputs, availableToolIds: ["file.read", "rg", "bash"] },
        () => "second",
      ),
    ).toBe("second");
  });

  it("ignores ordering that carries no meaning", () => {
    const { store } = fakeStore();
    freezeSystemPrompt(store, "session-1", inputs, () => "first");
    expect(
      freezeSystemPrompt(
        store,
        "session-1",
        { ...inputs, availableToolIds: ["rg", "file.read"] },
        () => "second",
      ),
    ).toBe("first");
  });

  it("separates signatures that differ in one unset section", () => {
    expect(systemPromptSignature(inputs)).not.toBe(
      systemPromptSignature({
        ...inputs,
        sections: { ...inputs.sections, rules: null },
      }),
    );
  });

  it("rebuilds a freeze written by an older composition version", () => {
    const signature = systemPromptSignature(inputs);
    const { store } = fakeStore({
      sessionMetadata: {
        latestSystemPrompt: "stale prompt",
        systemPromptFreeze: { version: 4, signature },
      },
    });
    let builds = 0;
    expect(
      freezeSystemPrompt(store, "session-1", inputs, () => {
        builds += 1;
        return "new prompt";
      }),
    ).toBe("new prompt");
    expect(builds).toBe(1);
  });
});
