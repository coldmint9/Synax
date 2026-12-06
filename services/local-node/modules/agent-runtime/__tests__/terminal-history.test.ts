import { expect, it } from "vitest";
import {
  capTerminalOutputTail,
  createTerminalWriteMemo,
  terminalWriteKey,
  TERMINAL_OUTPUT_TAIL_LIMIT,
  TERMINAL_TRUNCATION_MARKER,
} from "../terminal-history.js";

it("keeps a short tail untouched and cuts a long one to the last screenful", () => {
  const short = "npm install\nadded 12 packages\n";
  expect(capTerminalOutputTail(short)).toBe(short);
  expect(capTerminalOutputTail("")).toBe("");

  
  const long = `${"early output\n".repeat(2_000)}last line\n`;
  const capped = capTerminalOutputTail(long);
  expect(long.length).toBeGreaterThan(TERMINAL_OUTPUT_TAIL_LIMIT);
  expect(capped.startsWith(TERMINAL_TRUNCATION_MARKER)).toBe(true);
  expect(capped.endsWith("last line\n")).toBe(true);
  expect(capped.length).toBeLessThanOrEqual(TERMINAL_OUTPUT_TAIL_LIMIT + 1);
});

it("never splits a surrogate pair when it cuts", () => {
  
  const text = "😀".repeat(10) + "x".repeat(3);
  const capped = capTerminalOutputTail(text, 4);
  expect(capped.startsWith(TERMINAL_TRUNCATION_MARKER)).toBe(true);
  
  const first = capped.charCodeAt(1);
  expect(first >= 0xdc00 && first <= 0xdfff).toBe(false);
  expect(capped.endsWith("xxx")).toBe(true);
  
  expect(capTerminalOutputTail("😀😀😀", 4)).toBe("…😀😀");
});

it("treats a state change or new output as a different write", () => {
  const terminal = { id: "term-1", state: "running" };
  const first = terminalWriteKey(terminal, 4);
  expect(terminalWriteKey(terminal, 4)).toBe(first);
  expect(terminalWriteKey({ ...terminal, state: "ended" }, 4)).not.toBe(first);
  expect(terminalWriteKey({ ...terminal, endedAt: "2026-11-04T00:00:00.000Z" }, 4)).not.toBe(first);
  expect(terminalWriteKey(terminal, 5)).not.toBe(first);
});

it("skips the repeat of a write and keeps projects apart", () => {
  const memo = createTerminalWriteMemo();
  const key = terminalWriteKey({ id: "term-1", state: "running" }, 1);

  expect(memo.repeated("project-a", "term-1", key)).toBe(false);
  memo.remember("project-a", "term-1", key);
  expect(memo.repeated("project-a", "term-1", key)).toBe(true);

  
  expect(memo.repeated("project-b", "term-1", key)).toBe(false);
  
  expect(memo.repeated("project-a", "term-1", terminalWriteKey({ id: "term-1", state: "running" }, 2))).toBe(false);
});

it("bounds what terminals can make the facade remember", () => {
  const memo = createTerminalWriteMemo(8);
  for (let index = 0; index < 200; index += 1)
    memo.remember("project-a", `term-${index}`, `key-${index}`);
  expect(memo.size).toBeLessThanOrEqual(8);
  expect(memo.repeated("project-a", "term-199", "key-199")).toBe(true);
  expect(memo.repeated("project-a", "term-0", "key-0")).toBe(false);
});
