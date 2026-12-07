import { describe, expect, it } from "vitest";
import { BROWSER_TOOLS } from "../../../../mcp/browser/browser-manifest.js";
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
      availableToolIds: ["mcp.builtin-synax-browser.navigate", "bash"],
    });
    expect(withBrowser).toContain("### Screenshot evidence");
    expect(withBrowser).toContain("say the visual check is unverified");
  });

  it("includes screenshot guidance when Browser is reached through the MCP gateway", () => {
    const prompt = buildLoopSystemPrompt({
      ...base,
      availableToolIds: ["mcp.invoke"],
      browserMcpAvailable: true,
    });
    expect(prompt).toContain("### Screenshot evidence");
    expect(prompt).toContain("Browser element references become stale");
  });

  it("keeps a shell-only session from improvising a browser", () => {
    const shellOnly = buildLoopSystemPrompt({
      ...base,
      availableToolIds: ["bash", "run", "rg"],
    });
    expect(shellOnly).not.toContain("### Screenshot evidence");
    expect(shellOnly).not.toContain("mcp.builtin-synax-browser.serve");
  });

  it("carries the launch guidance on the tool, not in the prompt", () => {
    const navigate = BROWSER_TOOLS.find(
      (entry) => entry.name === "navigate",
    );
    expect(navigate?.description).toContain("mcp.builtin-synax-browser.serve");
    expect(navigate?.description).toContain("npx playwright install");
    expect(navigate?.description).toContain("file:// is blocked");
    
    expect(
      buildLoopSystemPrompt({ ...base, availableToolIds: ["mcp.builtin-synax-browser.navigate"] }),
    ).not.toContain("npx playwright install");
  });
});
