import { describe, expect, it } from "vitest";
import {
  capabilityDirectory, renderDirectoryIndex, searchCapabilities, withinTokenBudget,
} from "./search.js";
import type { CapabilityTool } from "./disclosure.js";

function tool(id: string, description: string, label = id): CapabilityTool {
  return { id, label, description, category: "mcp", mutability: "read", resumeBehavior: "none" };
}

describe("capability retrieval", () => {
  it("ranks keyword coverage above a partial name match", () => {
    const partial = tool("mcp.a.browser", "Browse items");
    const full = tool("mcp.b.capture", "Capture a screenshot", "Chrome browser");
    expect(searchCapabilities([partial, full], "browser screenshot")).toEqual([full, partial]);
  });
  it("searches camelCase names, Unicode and progressive details", () => {
    const read = { ...tool("mcp.docs.searchFiles", "查找文件"), progressiveDetails: "Includes full-page images" };
    expect(searchCapabilities([read], " FILES search ")).toEqual([read]);
    expect(searchCapabilities([read], "查找文件")).toEqual([read]);
    expect(searchCapabilities([read], "full page")).toEqual([read]);
  });
  it("matches Chinese sub-words inside a contiguous Han run", () => {
    const find = tool("mcp.docs.find", "按名称查找文件", "查找文件");
    for (const query of ["文件", "查找", "查找 文件", "查找文件"]) {
      expect(searchCapabilities([find], query)).toEqual([find]);
    }
  });
  it("matches bigrams of a tool label and rejects absent Han runs", () => {
    const entry = tool("mcp.rd.entry", "打开工作台", "搜索研发入口");
    expect(searchCapabilities([entry], "研发")).toEqual([entry]);
    expect(searchCapabilities([entry], "入口")).toEqual([entry]);
    expect(searchCapabilities([entry], "研发入口")).toEqual([entry]);
    expect(searchCapabilities([entry], "看板")).toEqual([]);
  });
  it("keeps whole-token ASCII weighting and camelCase splits", () => {
    const named = tool("mcp.file.patch", "Apply changes");
    const prose = tool("mcp.other", "patch a patch");
    expect(searchCapabilities([prose, named], "patch")[0]).toBe(named);
    const camel = tool("mcp.docs.searchFiles", "Find them");
    expect(searchCapabilities([camel], "search files")).toEqual([camel]);
  });
  it("keeps exact ID order without duplicates or search filtering", () => {
    const a = tool("mcp.a.read", "read");
    const b = tool("mcp.b.read", "read");
    expect(searchCapabilities([a, b], "unknown", "unknown", [b.id, a.id, b.id])).toEqual([b, a]);
  });
  it("lists every tool with a bounded summary instead of a sample", () => {
    const entries = Array.from({ length: 100 }, (_, index) =>
      tool(`mcp.docs.read_${index}`, "Read a record. Trailing prose must not reach the index."));
    const [group] = capabilityDirectory(entries);
    expect(group).toMatchObject({ group: "mcp.docs", count: 100 });
    expect(group.tools).toHaveLength(100);
    expect(group.tools[0]).toEqual({
      id: "mcp.docs.read_0",
      label: "mcp.docs.read_0",
      summary: "Read a record.",
    });
  });
  it("keeps the most recently used declarations inside the budget", () => {
    const entries = [
      { id: "a", tokens: 40, usedAt: 1 },
      { id: "b", tokens: 40, usedAt: 30 },
      { id: "c", tokens: 40, usedAt: 20 },
    ];
    expect(withinTokenBudget(entries, 80)).toEqual(["b", "c"]);
    expect(withinTokenBudget(entries, 1000)).toEqual(["b", "c", "a"]);
    
    expect(withinTokenBudget([{ id: "huge", tokens: 900, usedAt: 50 }], 100)).toEqual([]);
  });
  it("renders the whole index when it fits and degrades to counts when it does not", () => {
    const entries = Array.from({ length: 40 }, (_, index) => tool(`mcp.${index}.run`, "Run a job"));
    const flat = capabilityDirectory(entries);
    const roomy = renderDirectoryIndex(flat, 100_000);
    expect(roomy).toMatchObject({ degraded: 0, omitted: 0 });
    expect(roomy.text).toContain("mcp.39.run");
    const tight = renderDirectoryIndex(flat, 200);
    expect(tight.degraded).toBeGreaterThan(0);
    expect(tight.text.length).toBeLessThan(roomy.text.length);
    expect(tight.text).toContain('"group":"mcp.0"');
  });
});
