import { describe, expect, it } from "vitest";
import {
  buildSynaxRuntimeState,
  synaxModePromptRegistry,
} from "../../modules/agent-runtime/synax/synax-mode-prompt.js";

import "../super-coding.js";

function context(metadata: Record<string, unknown>) {
  return {
    mode: "super" as const,
    metadata: metadata as never,
    prompt: "",
  };
}

describe("super mode prompt composition", () => {
  it("gives the planner the lanes and the empty-graph directive", () => {
    expect(synaxModePromptRegistry.buildSection(context({}))).toContain(
      "## Super mode",
    );
    expect(buildSynaxRuntimeState(context({}))).toContain(
      "## Super mode: no graph yet",
    );
  });

  it("leaves a delegated child on its node brief", () => {
    
    const child = context({ subagentProfile: { version: 1 } });

    expect(synaxModePromptRegistry.buildSection(child)).toBeNull();
    expect(buildSynaxRuntimeState(child)).not.toContain("super.plan");
  });
});
