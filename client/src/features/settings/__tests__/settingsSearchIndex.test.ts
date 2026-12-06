import { describe, expect, it } from "vitest";
import { searchSettings, settingsSectionPath } from "../settingsSearchIndex";

describe("settings search index", () => {
  it("answers a Chinese concept with the section that owns it", () => {
    const hits = searchSettings("主题", { locale: "zh", projectId: "p1" });
    expect(hits[0].entry).toMatchObject({ id: "general", section: "general" });
    expect(hits[0].title).toBe("通用与外观");
  });

  it("matches English keywords regardless of the display locale", () => {
    const hits = searchSettings("api key", { locale: "zh", projectId: "p1" });
    expect(hits.map((hit) => hit.entry.section)).toContain("llmProviders");
  });

  it("names the keyword when the row title does not contain the query", () => {
    const hit = searchSettings("api key", {
      locale: "zh",
      projectId: "p1",
    }).find((entry) => entry.entry.section === "llmProviders");
    expect(hit?.matchedKeyword).toBe("api key");
  });

  it("does not repeat the query as a keyword when the title already matched", () => {
    const hit = searchSettings("mcp", { locale: "zh", projectId: "p1" })[0];
    expect(hit.matchedKeyword).toBeUndefined();
  });

  it("narrows with every term instead of widening", () => {
    expect(searchSettings("mcp 连接", { locale: "zh" })).toHaveLength(1);
    expect(searchSettings("mcp 不存在的词", { locale: "zh" })).toHaveLength(0);
  });

  it("hides project entries until a workspace is open", () => {
    expect(
      searchSettings("项目设置", { locale: "zh", projectId: null }),
    ).toHaveLength(0);
    expect(
      searchSettings("项目设置", { locale: "zh", projectId: "p1" })[0].entry.scope,
    ).toBe("project");
  });

  it("routes experimental features to their own section", () => {
    for (const query of ["本地记忆", "Flow", "experimental"]) {
      expect(
        searchSettings(query, { locale: "zh", projectId: "p1" })[0].entry,
      ).toMatchObject({ section: "experimental" });
    }
  });

  it("builds a link that opens the exact settings section", () => {
    expect(
      settingsSectionPath({ scope: "global", section: "mcpServers" }, "p1"),
    ).toBe("/settings?section=mcpServers");
    expect(
      settingsSectionPath({ scope: "project", section: "skill" }, "p 1"),
    ).toBe("/projects/p%201/settings?section=skill");
  });
});
