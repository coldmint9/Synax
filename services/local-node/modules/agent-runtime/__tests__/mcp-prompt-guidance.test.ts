import { describe, expect, it } from "vitest";
import {
  MCP_DIRECTORY_TOKEN_BUDGET,
  buildMcpDirectorySection,
  buildMcpGuidanceSection,
  buildMcpPromptSection,
} from "../mcp-prompt-guidance.js";
import { countTokens } from "../context-tokenizer.js";
import { nativeCapabilitiesEnabled } from "../native-capabilities/policy.js";
import type { AgentSession } from "../contracts.js";
import {
  SERENA_MCP_ID,
} from "../../../infrastructure/runtime/config/builtin-mcp-servers.js";

const serenaTool = (name: string) => `mcp.${SERENA_MCP_ID}.${name}`;

describe("built-in MCP guidance", () => {

  it("stays silent when the server is disabled, unmounted or absent", () => {
    expect(buildMcpGuidanceSection([])).toBe("");
    expect(buildMcpGuidanceSection(undefined)).toBe("");
    expect(buildMcpGuidanceSection(["rg", "file.read", "mcp.other-server.search"])).toBe("");
  });


  it("teaches Serena's operating manual when its tools exist", () => {
    const section = buildMcpGuidanceSection([
      serenaTool("initial_instructions"),
      serenaTool("find_symbol"),
    ]);

    expect(section).toContain("## Semantic code intelligence");
    expect(section).toContain("initial_instructions");
    expect(section).toContain(`mcp.${SERENA_MCP_ID}.`);
    expect(section).toContain("find_referencing_symbols");
    expect(section).toContain("0-based");
    expect(section).toContain("this session's worktree");
    expect(section).toContain("permission gate");
    
    expect(section).toContain("Exploration alone is reason enough");
  });

  it("makes Serena the first move for code work and keeps text tools for the rest", () => {
    const section = buildMcpGuidanceSection([serenaTool("find_symbol")]);
    const preference = section.indexOf(
      "- Reach for it first whenever the task explores, analyzes or changes code",
    );

    expect(preference).toBeGreaterThan(-1);
    
    expect(preference).toBeLessThan(section.indexOf("- Call `initial_instructions`"));
    for (const trigger of [
      "exploring or analyzing code that will not be edited",
      "locating where a symbol is defined or implemented",
      "tracing callers, call chains and the impact surface",
      "renaming a symbol across files",
      "replacing or inserting an implementation by symbol",
      "checking types and diagnostics",
      "finding your way in an unfamiliar module",
    ]) {
      expect(section).toContain(trigger);
    }

    const boundary = section.slice(section.indexOf("- Symbol tools need a symbol"));
    expect(boundary).toContain("`rg`, `file.read` and `bash`");
    for (const textOnly of [
      "plain-text search",
      "configuration",
      "logs",
      "generated artifacts",
      "non-code files",
      "builds",
      "git",
    ]) {
      expect(boundary).toContain(textOnly);
    }

    
    expect(section).toContain("structure-aware edits");
    expect(section).toContain("cannot see another checkout");
    expect(section).toContain("may start a language server");
    
    expect(section).not.toContain("outranks the general text-search guidance");
  });

  it("stays silent without Serena tools", () => {
    expect(
      buildMcpGuidanceSection(["rg", "mcp.other-server.search"]),
    ).not.toContain("## Semantic code intelligence");
    expect(
      buildMcpGuidanceSection([serenaTool("find_symbol")]),
    ).not.toContain("## Company code knowledge base");
    expect(
      buildMcpGuidanceSection(["mcp.builtin-serena-pro.search"]),
    ).not.toContain("## Semantic code intelligence");
  });

  it("teaches Serena's memory tools and keeps them apart from the app memory store", () => {
    const section = buildMcpGuidanceSection([
      serenaTool("find_symbol"),
      serenaTool("write_memory"),
    ]);

    for (const memoryTool of [
      "list_memories",
      "read_memory",
      "write_memory",
      "edit_memory",
      "rename_memory",
    ]) {
      expect(section).toContain(memoryTool);
    }
    expect(section).toContain("drafts the first set");
    expect(section).toContain(".serena/memories/");
    
    expect(section).toContain("`memory.write` / `memory.read`");
    expect(section).toContain("not to both");
    expect(section).toContain("goes stale");
  });

  it("drops the memory guidance when the server exposes no memory tools", () => {
    const section = buildMcpGuidanceSection([serenaTool("find_symbol")]);

    expect(section).not.toContain("list_memories");
    expect(section).not.toContain("drafts the first set");
    expect(section).not.toContain(".serena/memories/");
  });

});

describe("native capability gate", () => {
  const session = (profileId: string, backendId?: string) =>
    ({
      profileId,
      sessionMetadata: backendId ? { backend: { id: backendId } } : null,
    }) as unknown as AgentSession;
  const servers = [{ id: "docs", name: "Docs", description: "Search the docs" }];

  it("treats git backend sessions as unable to mount MCP", () => {
    expect(nativeCapabilitiesEnabled(session("executor"))).toBe(true);
    expect(nativeCapabilitiesEnabled(session("executor", "native"))).toBe(true);
    expect(nativeCapabilitiesEnabled(session("git-manager"))).toBe(false);
    expect(nativeCapabilitiesEnabled(session("git-merge-worker"))).toBe(false);
    expect(nativeCapabilitiesEnabled(session("executor", "git-manager"))).toBe(false);
  });


  it("renders the directory when native capabilities are enabled", () => {
    const section = buildMcpPromptSection({
      availableToolIds: [],
      nativeCapabilities: true,
      servers,
      mountedIds: [],
    });

    expect(section).toContain("## MCP servers");
    expect(section).toContain("`docs` — Docs — Search the docs");
  });
});

describe("global MCP directory", () => {
  const servers = [
    { id: "docs", name: "Docs", description: "Search the docs" },
    { id: "db", name: "Database" },
  ];

  it("lists unmounted servers and points at mcp.enable", () => {
    const section = buildMcpDirectorySection(servers, []);

    expect(section).toContain("## MCP servers");
    expect(section).toContain("`mcp.enable`");
    expect(section).toContain("`docs` — Docs — Search the docs");
    expect(section).toContain("`db` — Database");
  });

  it("keeps mounted servers in the catalog and marks them mounted", () => {
    const section = buildMcpDirectorySection(servers, ["docs"]);

    expect(section).toContain("`docs` — Docs — Search the docs — mounted");
    expect(section).toContain("`db` — Database");
  });

  it("renders the catalog with every server mounted", () => {
    const section = buildMcpDirectorySection(servers, ["docs", "db"]);

    expect(section).toContain("`docs` — Docs — Search the docs — mounted");
    expect(section).toContain("`db` — Database — mounted");
  });

  it("reports the background install state of a built-in server", () => {
    const withStates = [
      { id: "builtin-serena", name: "serena", readiness: "ready" as const },
      { id: "builtin-alibabacloud-sls", name: "alibabacloud-sls", readiness: "preparing" as const },
      {
        id: "builtin-broken",
        name: "broken",
        readiness: "unavailable" as const,
        note: "uv (uvx) is not installed",
      },
    ];

    const section = buildMcpDirectorySection(withStates, []);

    expect(section).toContain("`builtin-serena` — serena — ready");
    expect(section).toContain("`builtin-alibabacloud-sls` — alibabacloud-sls — preparing");
    expect(section).toContain("`builtin-broken` — broken — unavailable: uv (uvx) is not installed");
  });

  it("marks a workspace whose server is already running in the background", () => {
    const section = buildMcpDirectorySection(
      [{ id: "builtin-serena", name: "serena", readiness: "warm" as const }],
      [],
    );

    expect(section).toContain("`builtin-serena` — serena — warm");
    expect(section).toContain("no start-up");
  });

  it("shows cached capability summaries for unmounted servers", () => {
    const section = buildMcpDirectorySection(
      [
        {
          id: "docs",
          name: "Docs",
          description: "Search the docs",
          mountable: true,
          capability: {
            capabilities: "known",
            source: "manifest",
            count: 30,
            tools: [
              { name: "search", summary: "Search" },
              { name: "read", summary: "Read" },
              { name: "write", summary: "Write" },
            ],
            truncated: false,
          },
        },
      ],
      [],
    );

    expect(section).toContain(
      "capabilities: 30 tools (search, read, write, +27; captured)",
    );
  });

  it("points an uninspected server at mcp.inspect", () => {
    const section = buildMcpDirectorySection(
      [{ id: "docs", name: "Docs", mountable: true }],
      [],
    );

    expect(section).toContain("capabilities: not inspected");
    expect(section).toContain("mcp.inspect `docs`");
  });

  it("keeps every configured id inside the prompt budget", () => {
    const many = Array.from({ length: 64 }, (_, index) => ({
      id: `server-${index}`,
      name: `Server ${index}`,
      description: "A configured MCP server with a short description",
      mountable: true,
      capability: {
        capabilities: "known" as const,
        source: "manifest" as const,
        count: 12,
        tools: [
          { name: "search", summary: "Search" },
          { name: "read", summary: "Read" },
        ],
        truncated: false,
      },
    }));

    const section = buildMcpDirectorySection(many, []);

    expect(countTokens(section)).toBeLessThanOrEqual(MCP_DIRECTORY_TOKEN_BUDGET);
    expect(section).toContain("`server-63`");
  });

  it("renders nothing when no server is configured", () => {
    expect(buildMcpDirectorySection([], [])).toBe("");
  });

  it("tells the model to mount serena before code work while it is unmounted", () => {
    const section = buildMcpDirectorySection(
      [{ id: SERENA_MCP_ID, name: "serena", readiness: "warm" as const }],
      [],
    );

    expect(section).toContain("`mcp.enable builtin-serena`");
    expect(section).toContain("explores, analyzes, reads or changes code");
    
    
    expect(section).toContain("rest of this session");
    expect(section).toContain("skips the language-server cold start");
    expect(section).toContain("`rg`, `file.read` and `bash`");
  });

  it("drops the mount instruction once serena is mounted", () => {
    const withSerena = [{ id: SERENA_MCP_ID, name: "serena" }];
    const unmounted = buildMcpDirectorySection(withSerena, []);
    const mounted = buildMcpDirectorySection(withSerena, [SERENA_MCP_ID]);

    expect(unmounted).toContain("`mcp.enable builtin-serena`");
    expect(mounted).toContain("`builtin-serena` — serena — mounted");
    expect(mounted).not.toContain("`mcp.enable builtin-serena`");
    expect(mounted).not.toContain("cold start");
  });

  it("never mentions serena when it is not configured", () => {
    expect(buildMcpDirectorySection(servers, [])).not.toMatch(/serena/i);
    expect(buildMcpDirectorySection([{ id: "db", name: "Database" }], ["db"])).not.toMatch(
      /serena/i,
    );
  });
});
