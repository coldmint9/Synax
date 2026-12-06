import { describe, expect, it } from "vitest";
import { distinctTemplates, isDefaultMemberRole, memberTemplate, subagentTemplate, type FlowMemberTemplate } from "../member-templates";

type DirectoryEntry = Parameters<typeof memberTemplate>[0];

function colleague(overrides: Partial<DirectoryEntry["member"]> & { agentId?: string } = {}): DirectoryEntry {
  const { agentId = "ag_1", ...member } = overrides;
  return {
    member: { agentId, name: "阿澈", role: "前端", hue: 168, ...member },
    channels: [],
  } as DirectoryEntry;
}

const subagent: FlowMemberTemplate = {
  id: "subagent:s1",
  label: "评审员",
  source: "subagent",
  hue: 42,
  config: { name: "评审员", role: "评审员", hue: 42, instructions: "只看安全问题", skillIds: ["sk-review"], model: "custom-api:1/deepseek-flash" },
};

function onlyMembers(templates: FlowMemberTemplate[]): FlowMemberTemplate[] {
  return templates.filter((tpl) => tpl.source === "member");
}

describe("distinctTemplates", () => {
  it("offers no built-in occupation: a fresh hire starts from nothing", () => {
    expect(distinctTemplates([])).toEqual([]);
  });

  it("adds no template for a colleague hired from a subagent", () => {
    const hired = colleague({ name: "老砚", hue: 200, ...subagent.config });
    expect(onlyMembers(distinctTemplates([subagent, memberTemplate(hired)]))).toEqual([]);
  });

  it("offers a colleague with its own setup once, however many copies exist", () => {
    const custom = { role: "风控", instructions: "只跑只读检查" };
    const templates = distinctTemplates([
      memberTemplate(colleague({ agentId: "ag_a", name: "甲", ...custom })),
      memberTemplate(colleague({ agentId: "ag_b", name: "乙", hue: 6, ...custom })),
    ]);
    expect(onlyMembers(templates).map((tpl) => tpl.label)).toEqual(["甲"]);
  });

  it("ignores skill and MCP order when comparing setups", () => {
    const first = colleague({ agentId: "ag_a", name: "甲", instructions: "守夜", skillIds: ["sk-a", "sk-b"], mcpServerIds: ["mcp-a", "mcp-b"] });
    const second = colleague({ agentId: "ag_b", name: "乙", instructions: "守夜", skillIds: ["sk-b", "sk-a"], mcpServerIds: ["mcp-b", "mcp-a"] });
    expect(onlyMembers(distinctTemplates([memberTemplate(first), memberTemplate(second)]))).toHaveLength(1);
  });

  it("keeps a colleague whose duty text differs from a subagent's", () => {
    const tweaked = colleague({ name: "阿澈", role: "实现", instructions: "只做可访问性" });
    const templates = distinctTemplates([subagent, memberTemplate(tweaked)]);
    expect(onlyMembers(templates).map((tpl) => tpl.label)).toEqual(["阿澈"]);
  });

  it("carries a subagent's model, effort, skills and MCP servers onto the member", () => {
    expect(subagentTemplate({ id: "s2", name: "排障员", instructions: "先复现", thinkingMode: "deep", skillIds: ["sk-a"], mcpServerIds: ["mcp-a"] }, 12).config).toMatchObject({
      name: "排障员",
      reasoningEffort: "high",
      skillIds: ["sk-a"],
      mcpServerIds: ["mcp-a"],
    });
  });
});

describe("isDefaultMemberRole", () => {
  it("treats an empty or placeholder title as no intro", () => {
    expect(isDefaultMemberRole("")).toBe(true);
    expect(isDefaultMemberRole("  ")).toBe(true);
    expect(isDefaultMemberRole("默认能力")).toBe(true);
    expect(isDefaultMemberRole("Default capability")).toBe(true);
    expect(isDefaultMemberRole("实现")).toBe(false);
    expect(isDefaultMemberRole("前端")).toBe(false);
  });
});

describe("member-templates exports", () => {
  it("keeps the hire form's modules to templates and hue helpers", async () => {
    const module = await import("../member-templates");
    
    expect(Object.keys(module).sort()).toEqual([
      "FLOW_CREAM_HUE",
      "FLOW_DEFAULT_HUE",
      "FLOW_DEFAULT_MEMBER_ROLE",
      "FLOW_MEMBER_HUES",
      "distinctTemplates",
      "isDefaultMemberRole",
      "memberTemplate",
      "nextHue",
      "subagentTemplate",
    ]);
  });
});
