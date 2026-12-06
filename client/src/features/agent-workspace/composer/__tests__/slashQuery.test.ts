import { describe, expect, it } from "vitest";
import { findSlashQuery } from "../slashQuery";

const atEnd = (value: string) => findSlashQuery(value, value.length);

describe("slash query scope", () => {
  it("opens on a slash at the head of the message", () => {
    expect(atEnd("/")).toEqual({ start: 0, end: 1, search: "" });
    expect(atEnd("/comp")).toEqual({ start: 0, end: 5, search: "comp" });
    expect(atEnd("/file src/a.ts")).toEqual({
      start: 0,
      end: 14,
      reference: "file",
      search: "src/a.ts",
    });
  });

  it("keeps following one head token while the cursor stays on its line", () => {
    expect(findSlashQuery("/compact", 6)).toEqual({
      start: 0,
      end: 6,
      search: "compa",
    });
    expect(findSlashQuery("/compact\n后续说明", 8)).toEqual({
      start: 0,
      end: 8,
      search: "compact",
    });
    expect(findSlashQuery("/compact\n后续说明", 13)).toBeNull();
  });

  it("ignores every slash that is not the first character", () => {
    const drafts = [
      "请 /compact",
      "a /comp",
      "a\t/review",
      " /compact",
      "\n/compact",
      "看这里 /file src/a.ts",
      "https://example.com/review",
      "跑一下 `npm test` / 然后看看",
    ];
    for (const draft of drafts) expect(atEnd(draft)).toBeNull();
  });
});
