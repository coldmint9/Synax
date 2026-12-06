import { describe, expect, it } from "vitest";
import { summarizeToolInput } from "../tool-input-summary.js";







describe("tool input summaries", () => {
  it("keeps the path of a write whose content comes first", () => {
    const summary = summarizeToolInput({ content: "x".repeat(5_000), path: "docs/note.md" });
    expect(summary.length).toBe(1_000);
    expect(summary.startsWith('{"path":"docs/note.md","content":"xxx')).toBe(true);
  });

  it("keeps a command first while preserving the rest of the order", () => {
    expect(summarizeToolInput({ cwd: "/tmp", command: "npm test", timeoutMs: 1_000 }))
      .toBe('{"command":"npm test","cwd":"/tmp","timeoutMs":1000}');
  });

  it("keeps the action title first so a long payload cannot drop it", () => {
    const summary = summarizeToolInput({
      content: "x".repeat(5_000),
      command: "npm test",
      actionTitle: "Type-check client",
    });
    expect(summary.startsWith('{"actionTitle":"Type-check client","command":"npm test","content":"xxx')).toBe(true);
  });

  it("leaves arguments with nothing to name alone", () => {
    expect(summarizeToolInput("npm test")).toBe("npm test");
    expect(summarizeToolInput(null)).toBe("null");
    expect(summarizeToolInput([{ path: "a" }])).toBe('[{"path":"a"}]');
  });

  it("caps a summary the identifying argument alone cannot fill", () => {
    expect(summarizeToolInput({ command: "y".repeat(2_000) }).length).toBe(1_000);
  });
});
