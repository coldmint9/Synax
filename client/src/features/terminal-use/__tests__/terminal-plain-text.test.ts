import { describe, expect, it } from "vitest";
import { terminalPlainLine, terminalTailLines } from "../terminal-plain-text";







const ZSH_PROMPT =
  "\x1b[1m\x1b[7m%\x1b[27m\x1b[1m\x1b[0m\r \r\x1b]2;developer@host:~/repo\x07\x1b]1;repo\x07" +
  "\x1b[0m\x1b[27m\x1b[24m\x1b[J\x1b[01;32m➜  \x1b[36msynax-harness\x1b[00m \x1b[01;34mgit:(\x1b[31mmaster\x1b[34m) \x1b[33m✗\x1b[00m \x1b[K" +
  "p\bpython3 -q\x1b[10D\x1b[32mp\x1b[32my\x1b[32mt\x1b[32mh\x1b[32mo\x1b[32mn\x1b[32m3\x1b[39m\x1b[3C\x1b[?1l\x1b>\x1b[?2004l\r";

describe("terminal plain text", () => {
  it("replays a shell redraw down to what the line finally showed", () => {
    expect(terminalPlainLine(ZSH_PROMPT)).toBe("➜  synax-harness git:(master) ✗ python3 -q");
  });

  it("keeps the newest state of a line the program rewrote in place", () => {
    expect(terminalPlainLine("progress 40%\rprogress 100%")).toBe("progress 100%");
  });

  it("drops the residue a clear-to-end-of-line removed", () => {
    expect(terminalPlainLine("old text\r\x1b[Knew")).toBe("new");
  });

  it("leaves plain output untouched, CJK and tabs included", () => {
    expect(terminalPlainLine("采集第 1/5 项 ... ok")).toBe("采集第 1/5 项 ... ok");
    expect(terminalPlainLine("a\tb  ")).toBe("a\tb");
    expect(terminalPlainLine("终端仍未结束")).toBe("终端仍未结束");
  });

  it("drops window titles and other ESC-introduced strings", () => {
    expect(terminalPlainLine("\x1b]0;title\x07ready")).toBe("ready");
    expect(terminalPlainLine("\x1b]2;t\x1b\\done")).toBe("done");
    expect(terminalPlainLine("\x1bPdata\x1b\\visible")).toBe("visible");
  });

  it("shows the newest lines that still say something", () => {
    const lines = ["\x1b[32mone\x1b[0m", "\x1b[K", "", "\x1b[?2004htwo", "   "];
    expect(terminalTailLines(lines, 3)).toEqual(["one", "two"]);
    expect(terminalTailLines(lines, 1)).toEqual(["two"]);
    expect(terminalTailLines([], 3)).toEqual([]);
  });
});
