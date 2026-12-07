import { BROWSER_MCP_ID } from "../../../../mcp/browser/browser-manifest.js";
import { describe, expect, it } from "vitest";
import { buildMcpRoutingSection } from "../mcp-prompt-guidance.js";
import { buildLoopSystemPrompt } from "../loop-prompt.js";
import { synaxAgentProfile } from "../synax/synax-agent-profile.js";
import {
  SERENA_MCP_ID,
  TERMINAL_USE_MCP_ID,
  builtinMcpRoutingHints,
} from "../../../infrastructure/runtime/config/builtin-mcp-servers.js";

const tool = (serverId: string, name = "any") => `mcp.${serverId}.${name}`;
const base = { profile: synaxAgentProfile, context: null, loopHintsOverride: [] };

describe("built-in MCP routing hints", () => {
  it("gives every built-in server a trigger sentence", () => {
    const ids = builtinMcpRoutingHints().map((hint) => hint.id);
    expect(ids).toEqual([
      SERENA_MCP_ID,
      BROWSER_MCP_ID,
      TERMINAL_USE_MCP_ID,
    ]);
    for (const hint of builtinMcpRoutingHints()) {
      expect(hint.useWhen.trim().length).toBeGreaterThan(20);
    }
  });
});

describe("MCP tool routing section", () => {
  it("stays silent when no built-in server is mounted", () => {
    expect(buildMcpRoutingSection(undefined)).toBe("");
    expect(buildMcpRoutingSection([])).toBe("");
    expect(buildMcpRoutingSection(["rg", "file.read", "mcp.other.search"])).toBe("");
  });

  it("does not confuse a similarly named server with a built-in one", () => {
    expect(buildMcpRoutingSection(["mcp.builtin-serena-pro.search"])).toBe("");
  });

  it("renders a row only for each mounted server", () => {
    const section = buildMcpRoutingSection([tool(TERMINAL_USE_MCP_ID, "terminal_list")]);
    expect(section).toContain("## MCP tool routing");
    expect(section).toContain(`mcp.${TERMINAL_USE_MCP_ID}.*`);
    expect(section).not.toContain(`mcp.${SERENA_MCP_ID}.*`);
    expect(section).not.toContain("Boundaries:");
  });



  it("lists rows in catalog order", () => {
    const section = buildMcpRoutingSection([
      tool(TERMINAL_USE_MCP_ID),
      tool(SERENA_MCP_ID),
    ]);
    const at = (id: string) => section.indexOf(`mcp.${id}.*`);
    expect(at(SERENA_MCP_ID)).toBeLessThan(at(TERMINAL_USE_MCP_ID));
  });
});

describe("routing in the loop prompt", () => {
  const routing = buildMcpRoutingSection([tool(SERENA_MCP_ID, "find_symbol")]);

  it("keeps the unconditional text-tool preference without a routing section", () => {
    const prompt = buildLoopSystemPrompt({ ...base, availableToolIds: ["rg", "file.read"] });
    expect(prompt).toContain(
      "Prefer available file/search tools for bounded inspection. Read an existing file before editing it.",
    );
    expect(prompt).not.toContain("## MCP tool routing");
  });

  it("scopes the text-tool preference once a routing section exists", () => {
    const prompt = buildLoopSystemPrompt({
      ...base,
      availableToolIds: ["rg", "file.read", tool(SERENA_MCP_ID, "find_symbol")],
      mcpRoutingSection: routing,
    });
    expect(prompt).toContain("of text, configuration and logs");
    expect(prompt).toContain("start with that row's server instead");
    expect(prompt).not.toContain(
      "Prefer available file/search tools for bounded inspection. Read",
    );
  });

  it("places the routing table after Tool use and before Testing", () => {
    const prompt = buildLoopSystemPrompt({
      ...base,
      availableToolIds: ["rg", "file.read", "bash", tool(SERENA_MCP_ID, "find_symbol")],
      mcpRoutingSection: routing,
    });
    const toolUse = prompt.indexOf("## Tool use");
    const routed = prompt.indexOf("## MCP tool routing");
    const testing = prompt.indexOf("## Testing");
    expect(toolUse).toBeGreaterThan(-1);
    expect(routed).toBeGreaterThan(toolUse);
    expect(testing).toBeGreaterThan(routed);
  });

  it("ignores a blank routing section", () => {
    const prompt = buildLoopSystemPrompt({
      ...base,
      availableToolIds: ["rg", "file.read"],
      mcpRoutingSection: "  ",
    });
    expect(prompt).toContain("Prefer available file/search tools for bounded inspection. Read");
    expect(prompt).not.toContain("## MCP tool routing");
  });
});
