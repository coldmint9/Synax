import { expect, it } from "vitest";
import { storedTurnReferences } from "../turn-reference-metadata.js";

it("keeps the reference kinds a submit accepts, with their labels", () => {
  expect(
    storedTurnReferences([
      { kind: "mcp", id: "serena", label: "Serena" },
      { kind: "skill", id: "synax-builtin/code-review" },
      { kind: "file", id: "src/a.ts", label: "a.ts" },
      { kind: "subagent", id: "tpl_1", label: "Reviewer" },
    ]),
  ).toEqual([
    { kind: "mcp", id: "serena", label: "Serena" },
    { kind: "skill", id: "synax-builtin/code-review" },
    { kind: "file", id: "src/a.ts", label: "a.ts" },
    { kind: "subagent", id: "tpl_1", label: "Reviewer" },
  ]);
});

it("drops malformed, unknown and duplicate stored references", () => {
  expect(
    storedTurnReferences([
      null,
      "mcp",
      { kind: "browser", id: "x" },
      { kind: "file" },
      { kind: "file", id: "" },
      { kind: "file", id: "a".repeat(1025) },
      { kind: "file", id: "a.ts" },
      { kind: "file", id: "a.ts", label: "again" },
      { kind: "file", id: "b.ts", label: 42 },
      { kind: "file", id: "c.ts", label: "x".repeat(257) },
    ]),
  ).toEqual([
    { kind: "file", id: "a.ts" },
    { kind: "file", id: "b.ts" },
    { kind: "file", id: "c.ts" },
  ]);
});

it("caps a stored list at the submit ceiling", () => {
  const many = Array.from({ length: 25 }, (_, index) => ({
    kind: "file",
    id: `f${index}.ts`,
  }));

  expect(storedTurnReferences(many)).toHaveLength(20);
});

it("treats anything that is not a list as no references", () => {
  expect(storedTurnReferences(undefined)).toEqual([]);
  expect(storedTurnReferences("mcp")).toEqual([]);
  expect(storedTurnReferences({ kind: "mcp", id: "serena" })).toEqual([]);
});
