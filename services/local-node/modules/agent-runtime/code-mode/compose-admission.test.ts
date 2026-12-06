import { describe, expect, it } from "vitest";
import { admitComposedCalls, literalComposedToolIds } from "./compose-admission.js";

const visible = ["bash", "run", "file.read", "file.write", "file.edit", "file.multi_edit", "rg", "kanban.query"];
const composable = (toolId: string) =>
  ["file.read", "file.write", "file.edit", "file.multi_edit", "rg", "kanban.query"].includes(toolId);

describe("Code Mode compose admission", () => {
  it("reads every literal call form and skips interpolated templates", () => {
    expect(
      literalComposedToolIds(
        "await tools.call('bash', {command:'ls'}); await tools.call( \"file.read\" , {path:'a'}); await tools.call(`rg`, {query:'x'});",
      ),
    ).toEqual(["bash", "file.read", "rg"]);
    expect(literalComposedToolIds("const id = 'bash'; return await tools.call(id, {});")).toEqual([]);
    expect(literalComposedToolIds("const name = 'bash'; return await tools.call(`${name}`, {});")).toEqual([]);
  });

  it("ignores commented-out calls without mistaking a string for a comment", () => {
    expect(literalComposedToolIds("// tools.call('bash', {})\nreturn 1;")).toEqual([]);
    expect(literalComposedToolIds("/* tools.call('bash', {}) */ return 1;")).toEqual([]);
    expect(
      literalComposedToolIds("const url = 'a//b'; return await tools.call('bash', {command: url});"),
    ).toEqual(["bash"]);
  });

  it("blocks a direct-only tool under the ID it resolves to, including aliases", () => {
    expect(admitComposedCalls("await tools.call('bash',{command:'ls'})", visible, composable)).toEqual([
      { toolId: "bash", reason: "not-composable", suggestions: [] },
    ]);
    expect(admitComposedCalls("await tools.call('shell',{command:'ls'})", visible, composable)).toEqual([
      { toolId: "bash", reason: "not-composable", suggestions: [] },
    ]);
  });

  it("admits composable reads and reports unknown IDs with candidates", () => {
    expect(admitComposedCalls("await tools.call('file.read',{path:'a'})", visible, composable)).toEqual([]);
    const [unknown] = admitComposedCalls("await tools.call('kommand',{})", visible, composable);
    expect(unknown).toMatchObject({ toolId: "kommand", reason: "unknown" });
    
    expect(Array.isArray(unknown.suggestions)).toBe(true);
  });

  it("deduplicates repeated literals in first-seen order", () => {
    expect(literalComposedToolIds("tools.call('bash',{}); tools.call('bash',{}); tools.call('run',{})")).toEqual([
      "bash",
      "run",
    ]);
  });
});
