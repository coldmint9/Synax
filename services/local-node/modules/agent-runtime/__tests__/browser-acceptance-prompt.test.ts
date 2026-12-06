import { describe, expect, it } from "vitest";
import { BROWSER_ENTRIES } from "../../../../tool-host/providers/browser/browser-manifest.js";
import { buildLoopSystemPrompt } from "../loop-prompt.js";
import { synaxAgentProfile } from "../synax/synax-agent-profile.js";

const base = {
  profile: synaxAgentProfile,
  context: null,
  loopHintsOverride: [],
};

describe("browser acceptance guidance", () => {
  it("asks for screenshot evidence only when a browser tool is mounted", () => {
    const withBrowser = buildLoopSystemPrompt({
      ...base,
      availableToolIds: ["browser.navigate", "bash"],
    });
    expect(withBrowser).toContain("### Screenshot evidence");
    expect(withBrowser).toContain("say the visual check is unverified");
  });

  it("keeps a shell-only session from improvising a browser", () => {
    const shellOnly = buildLoopSystemPrompt({
      ...base,
      availableToolIds: ["bash", "run", "rg"],
    });
    expect(shellOnly).not.toContain("### Screenshot evidence");
    expect(shellOnly).not.toContain("browser.serve");
  });

  it("carries the launch guidance on the tool, not in the prompt", () => {
    const navigate = BROWSER_ENTRIES.find(
      (entry) => entry.name === "browser.navigate",
    );
    expect(navigate?.description).toContain("browser.serve");
    expect(navigate?.description).toContain("npx playwright install");
    expect(navigate?.description).toContain("file:// is blocked");
    
    expect(
      buildLoopSystemPrompt({ ...base, availableToolIds: ["browser.navigate"] }),
    ).not.toContain("npx playwright install");
  });
});
