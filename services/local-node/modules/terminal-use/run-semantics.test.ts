import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeTerminal, FakeTerminalManager } from "./__fixtures__/fake-terminal-manager.js";
import {
  capOutput,
  escapeForPrintfB,
  frameCommand,
  MAX_OUTPUT_BYTES,
  newSentinelToken,
  runCommand,
  sentinelPattern,
  stripRunOutput,
  stripTerminalEscapes,
} from "./run-semantics.js";

let manager: FakeTerminalManager;
let terminal: FakeTerminal;
const id = "pty_run";

beforeEach(() => {
  vi.useFakeTimers();
  manager = new FakeTerminalManager();
  terminal = manager.seed({ id });
});
afterEach(() => vi.useRealTimers());

const flush = (ms = 100) => vi.advanceTimersByTimeAsync(ms);


function tokenOf(written: string): string {
  const match = /printf '\\036%s:%d\\036\\n' ([0-9a-f]{16}) \$\?$/.exec(written.replace(/\n$/, ""));
  if (!match) throw new Error(`no sentinel in ${JSON.stringify(written)}`);
  return match[1];
}


const markerLine = (token: string) => `\x1e${token}:B\x1e\n`;


function zshEcho(written: string, output: string, token: string, code: number): string {
  return `e\b${written}\x1b[?2004l\r\n${markerLine(token)}${output}\x1e${token}:${code}\x1e\ndeveloper@host ~ % \x1b[K\x1b[?2004h`;
}


function bashEcho(written: string, output: string, token: string, code: number): string {
  return `${written}\n${markerLine(token)}${output}\x1e${token}:${code}\x1e\nbash$ `;
}


const PROMPT = `\x1b[1m\x1b[7m%\x1b[27m\x1b[K \x1b[?2004h`;










function omzTypedLine(token: string): string {
  const typed = `whoami; printf '\\036%s:%d\\036\\n' ${token} $?`;
  const sgr = (text: string, code: number, pad = "") => [...text].map((ch) => `\x1b[${code}m${ch}${pad}`).join("");
  const redraw = `${sgr("whoami;", 32)}\x1b[2C${sgr("printf", 32)}${sgr(" '\\036%s:%d\\036\\n'", 33, " ")}\x1b[20C`;
  const titles = `\x1b]2;${typed}\x07\x1b]1;whoami;\x07`;
  return `w\b${typed}\x1b[${typed.length}D${redraw}\x1b[?1l\x1b>\x1b[?2004l\r\n${titles}`;
}

describe("regression: the real zsh captures from the smoke test", () => {
  it("capture A: the redrawn per-character SGR echo and the OSC titles never reach the output", async () => {
    terminal.onWrite = (data, t) => {
      const token = tokenOf(data);
      setTimeout(() => t.emit(`${omzTypedLine(token)}${markerLine(token)}developer\r\n\x1e${token}:0\x1e\r\n${PROMPT}`), 5);
    };
    const promise = runCommand(manager, { terminalId: id, sentinel: true }, "whoami");
    await flush();
    const result = await promise;
    expect(result.output).toBe("developer");
    expect(result).toMatchObject({ exitCode: 0, evidence: "sentinel", timedOut: false, interrupted: false });
  });

  it("capture B: the plain single-batch echo (`w` BS line, bracketed paste off, CR CR LF) yields the same", async () => {
    terminal.onWrite = (data, t) => {
      const token = tokenOf(data);
      const typed = `whoami; printf '\\036%s:%d\\036\\n' ${token} $?`;
      setTimeout(() => t.emit(`w\b${typed}\x1b[?2004l\r\r\n${markerLine(token)}developer\r\n\x1e${token}:0\x1e\r\n${PROMPT}`), 5);
    };
    const promise = runCommand(manager, { terminalId: id, sentinel: true }, "whoami");
    await flush();
    const result = await promise;
    expect(result.output).toBe("developer");
    expect(result).toMatchObject({ exitCode: 0, evidence: "sentinel", timedOut: false, interrupted: false });
  });
});

describe("sentinel framing", () => {
  it("frames a plain command between the start marker and the exit sentinel, keeping $? of the command", () => {
    const token = newSentinelToken();
    expect(frameCommand("cd /tmp", token)).toBe(
      `printf '\\036%s:B\\036\\n' ${token}; cd /tmp; printf '\\036%s:%d\\036\\n' ${token} $?`,
    );
    expect(token).toMatch(/^[0-9a-f]{16}$/);
    expect(newSentinelToken()).not.toBe(token);
  });

  it("routes quotes, newlines and shell metacharacters through eval + printf %b, after the marker", () => {
    const token = newSentinelToken();
    const command = "echo \"a\\nb\" && printf '%s\\n' \"it's\"";
    const framed = frameCommand(command, token);
    
    expect(framed).toBe(
      `printf '\\036%s:B\\036\\n' ${token}; eval "$(printf '%b' 'echo "a\\\\nb" && printf \\047%s\\\\n\\047 "it\\047s"')"; printf '\\036%s:%d\\036\\n' ${token} $?`,
    );
    expect(frameCommand("sleep 5 &", token)).toContain(`; eval "$(printf '%b' 'sleep 5 &')";`);
    expect(frameCommand("echo a # comment", token)).toContain(`; eval "$(printf '%b'`);
    expect(frameCommand("ls -la /var/log", token)).not.toContain("eval");
  });

  it("escapes for printf %b: backslash, quote, newline, tab and other control characters", () => {
    expect(escapeForPrintfB("a\\b'c\nd\te\x01")).toBe("a\\\\b\\047c\\nd\\te\\0001");
  });

  it("the sentinel pattern matches only the RS-framed token, never the echoed command text nor the marker", () => {
    const token = newSentinelToken();
    const pattern = sentinelPattern(token);
    const written = frameCommand("false", token);
    expect(pattern.test(written)).toBe(false);
    expect(pattern.exec(`out\n\x1e${token}:1\x1e\n`)?.[1]).toBe("1");
    expect(pattern.test(`\x1e${"0".repeat(16)}:1\x1e`)).toBe(false);
    expect(pattern.test(markerLine(token))).toBe(false);
    expect(pattern.test(omzTypedLine(token))).toBe(false);
  });
});

describe("runCommand on a structured session", () => {
  it("parses the exit code from the sentinel and returns only what followed the marker", async () => {
    terminal.onWrite = (data, t) => {
      const token = tokenOf(data);
      setTimeout(() => t.emit(zshEcho(data.replace(/\n$/, ""), "hello\r\nworld\r\n", token, 0)), 5);
    };
    const promise = runCommand(manager, { terminalId: id, sentinel: true }, "printf 'hello\\nworld\\n'", { requestId: "run-req-0001" });
    await flush();
    const result = await promise;
    expect(result).toMatchObject({ exitCode: 0, evidence: "sentinel", timedOut: false, interrupted: false, truncated: false });
    expect(result.output).toBe("hello\nworld");
    expect(result.output).not.toContain("printf '\\036");
    expect(result.cursor).toBe(terminal.sequence);
    expect(manager.terminals.get(id)!.inputs.has("run-req-0001")).toBe(true);
  });

  it("reports a non-zero exit code with the bash echo shape", async () => {
    terminal.onWrite = (data, t) => {
      const token = tokenOf(data);
      setTimeout(() => t.emit(bashEcho(data.replace(/\n$/, ""), "", token, 1)), 5);
    };
    const promise = runCommand(manager, { terminalId: id, sentinel: true }, "false");
    await flush();
    expect(await promise).toMatchObject({ exitCode: 1, evidence: "sentinel", output: "" });
  });

  it("ignores output with the same sentinel shape but a different token", async () => {
    const stale = "0".repeat(16);
    terminal.onWrite = (data, t) => {
      const token = tokenOf(data);
      
      
      setTimeout(() => t.emit(`${data.replace(/\n$/, "")}\n${markerLine(token)}\x1e${stale}:1\x1e\nboom\n\x1e${token}:3\x1e\nbash$ `), 5);
    };
    const promise = runCommand(manager, { terminalId: id, sentinel: true }, "exit 3");
    await flush();
    expect(await promise).toMatchObject({ exitCode: 3, evidence: "sentinel", output: `${stale}:1\nboom` });
  });

  it("output is taken from the marker even when the echo was broken by terminal wrapping (zsh re-echo, bash padding)", async () => {
    const command = `echo ${"x".repeat(80)}`;
    for (const shell of ["zsh", "bash"]) {
      terminal = manager.seed({ id: `pty_wrap_${shell}` });
      
      if (shell === "bash") terminal.emit("bash$ ");
      terminal.onWrite = (data, t) => {
        const line = data.replace(/\n$/, "");
        const token = tokenOf(data);
        const at = 60;
        
        const echo =
          shell === "zsh"
            ? `e\b${line.slice(0, at)} \r\x1b[K${line[at]}\r${line.slice(at)}\x1b[?2004l\r\n`
            : `${line.slice(0, at)} \r${line.slice(at)}\r\n`;
        setTimeout(() => t.emit(`${echo}${markerLine(token)}ok\r\n\x1e${token}:0\x1e\n`), 5);
      };
      const promise = runCommand(manager, { terminalId: `pty_wrap_${shell}`, sentinel: true }, command);
      await flush();
      expect((await promise).output, shell).toBe("ok");
    }
  });

  it("returns the command's output exactly although zsh wrapped and re-echoed an eval-framed line as on this host", async () => {
    const command = `printf '%s\\n' "it's" && echo "two\nlines"`;
    terminal.onWrite = (data, t) => {
      const line = data.replace(/\n$/, "");
      const token = tokenOf(data);
      
      const captured = `e\b${line.slice(0, 73)} \r\x1b[K${line[73]}\r${line.slice(73)}\x1b[?2004l\r\n${markerLine(token)}it's\ntwo\nlines\n\x1e${token}:0\x1e\n`;
      setTimeout(() => t.emit(captured), 5);
    };
    const promise = runCommand(manager, { terminalId: id, sentinel: true }, command);
    await flush();
    expect(await promise).toMatchObject({ exitCode: 0, output: "it's\ntwo\nlines" });
  });

  it("keeps newlines and quotes intact through the eval framing", async () => {
    terminal.onWrite = (data, t) => {
      const token = tokenOf(data);
      setTimeout(() => t.emit(bashEcho(data.replace(/\n$/, ""), "a\r\nb\r\nit's\r\n", token, 0)), 5);
    };
    const promise = runCommand(manager, { terminalId: id, sentinel: true }, "echo \"a\\nb\"; printf '%s\\n' \"it's\"");
    await flush();
    expect(await promise).toMatchObject({ exitCode: 0, output: "a\nb\nit's" });
  });

  it("times out without a sentinel: timedOut true, exitCode null, the command untouched", async () => {
    terminal.onWrite = () => {};
    const promise = runCommand(manager, { terminalId: id, sentinel: true }, "sleep 1000", { timeoutMs: 1_000 });
    await flush(1_100);
    const result = await promise;
    expect(result).toMatchObject({ exitCode: null, evidence: "sentinel", timedOut: true, interrupted: false });
    expect(result.note).toMatch(/still be running/i);
    expect(terminal.inputs.size).toBe(1);
  });

  it("settles as interrupted with exitCode null when the run is aborted", async () => {
    terminal.onWrite = () => {};
    const controller = new AbortController();
    const promise = runCommand(manager, { terminalId: id, sentinel: true }, "sleep 1000", { timeoutMs: 60_000, signal: controller.signal });
    await flush();
    controller.abort();
    const result = await promise;
    expect(result).toMatchObject({ exitCode: null, evidence: "sentinel", interrupted: true, timedOut: false });
  });

  it("does not write when aborted before the command was sent", async () => {
    const controller = new AbortController();
    controller.abort();
    const result = await runCommand(manager, { terminalId: id, sentinel: true }, "pwd", { signal: controller.signal });
    expect(result).toMatchObject({ exitCode: null, interrupted: true });
    expect(terminal.inputs.size).toBe(0);
  });

  it("reports a session that ends before the sentinel instead of waiting for the timeout", async () => {
    terminal.onWrite = (_data, t) =>
      setTimeout(() => {
        t.emit("Connection closed.\r\n");
        t.exit(255);
      }, 5);
    const promise = runCommand(manager, { terminalId: id, sentinel: true }, "whoami", { timeoutMs: 60_000 });
    await flush();
    const result = await promise;
    expect(result).toMatchObject({ exitCode: null, evidence: "sentinel", timedOut: false });
    expect(result.note).toMatch(/ended/i);
  });

  it("caps the output at 16 KiB and marks it truncated", async () => {
    terminal.onWrite = (data, t) => {
      const token = tokenOf(data);
      setTimeout(() => t.emit(bashEcho(data.replace(/\n$/, ""), `${"y".repeat(40_000)}\n`, token, 0)), 5);
    };
    const promise = runCommand(manager, { terminalId: id, sentinel: true }, "yes | head -c 40000");
    await flush();
    const result = await promise;
    expect(result.truncated).toBe(true);
    expect(Buffer.byteLength(result.output)).toBeLessThanOrEqual(MAX_OUTPUT_BYTES);
    expect(result.output.startsWith("y")).toBe(true);
  });

  it("takes the exit code from the pattern wait's tail window when the bounded read lost the sentinel", async () => {
    
    
    
    const lines = Array.from({ length: 600 }, (_, i) => `line${i + 1}`);
    terminal.onWrite = (data, t) => {
      const token = tokenOf(data);
      setTimeout(() => {
        t.emit(`${data.replace(/\n$/, "")}\n`);
        t.emit(markerLine(token));
        for (const line of lines) t.emit(`${line}\r\n`);
        t.emit(`\x1e${token}:3\x1e\nbash$ `);
      }, 5);
    };
    const promise = runCommand(manager, { terminalId: id, sentinel: true }, "( for i in $(seq 1 600); do echo line$i; done; exit 3 )");
    await flush();
    const result = await promise;
    expect(result).toMatchObject({ exitCode: 3, evidence: "sentinel", timedOut: false, interrupted: false, truncated: true });
    expect(result.note).toBeUndefined();
    
    expect(result.output.startsWith("line1\n")).toBe(true);
    expect(result.output).not.toContain("line600");
    expect(result.output).not.toContain("\x1e");
    expect(result.cursor).toBeLessThan(terminal.sequence);
  });

  it("frames and strips an 8000-character command quickly", async () => {
    const command = `echo ${"z".repeat(7_990)}`;
    terminal.onWrite = (data, t) => {
      const token = tokenOf(data);
      setTimeout(() => t.emit(bashEcho(data.replace(/\n$/, ""), "done\n", token, 0)), 5);
    };
    const started = performance.now();
    const promise = runCommand(manager, { terminalId: id, sentinel: true }, command);
    await flush();
    const result = await promise;
    expect(result).toMatchObject({ exitCode: 0, output: "done" });
    expect(performance.now() - started).toBeLessThan(2_000);
  });
});

describe("runCommand on an interactive session", () => {
  it("writes the command, waits for idle and reports exitCode null with evidence idle", async () => {
    terminal.onWrite = (data, t) => setTimeout(() => t.emit(`${data}hello\r\n`), 5);
    const promise = runCommand(manager, { terminalId: id, sentinel: false }, "hello", { requestId: "run-req-0002" });
    await flush(700);
    const result = await promise;
    expect([...terminal.inputs.values()]).toEqual(["false:hello\n"]);
    expect(result).toMatchObject({ exitCode: null, evidence: "idle", timedOut: false, interrupted: false, output: "hello" });
    expect(result.note).toMatch(/exit code/i);
  });

  it("uses an explicit pattern expectation and reports evidence pattern", async () => {
    terminal.onWrite = (data, t) => setTimeout(() => t.emit(`${data}thinking...\r\nready\r\n`), 5);
    const promise = runCommand(manager, { terminalId: id, sentinel: false }, "1+1", { expect: { pattern: "ready" } });
    await flush();
    expect(await promise).toMatchObject({ exitCode: null, evidence: "pattern", timedOut: false, output: "thinking...\nready" });
  });

  it("reports a program that exits", async () => {
    terminal.onWrite = (data, t) =>
      setTimeout(() => {
        t.emit(`${data}bye\r\n`);
        t.exit(0);
      }, 5);
    const promise = runCommand(manager, { terminalId: id, sentinel: false }, "quit");
    await flush();
    expect(await promise).toMatchObject({ exitCode: null, evidence: "idle", timedOut: false, output: "bye" });
  });
});

describe("output shaping", () => {
  it("takes the output from the marker line to the sentinel: typed-ahead duplicate echoes and the prompt after stay out", () => {
    const token = newSentinelToken();
    const written = frameCommand("pwd", token);
    
    const raw = `\r${written}\n\r\x1b[Jhost /tmp % ${written}\x1b[?2004l\r\n\x1e${token}:B\x1e\n/tmp\n\x1e${token}:0\x1e\nhost /tmp % `;
    const output = stripRunOutput(raw, token);
    expect(output).toBe("/tmp");
    expect(output).not.toContain(written);
    expect(output).not.toContain(token);
    
    expect(stripRunOutput(raw.replace("\n/tmp\n", `\n${written}\n/tmp\n`), token)).toBe(`${written}\n/tmp`);
  });

  it("falls back to everything before the sentinel when the marker fell outside the read window", () => {
    const token = newSentinelToken();
    
    const raw = `line1\r\nline2\r\n\x1e${token}:0\x1e\nhost /tmp % `;
    expect(stripRunOutput(raw, token)).toBe("line1\nline2");
    
    expect(stripRunOutput(`${markerLine(token)}partial out\r\n`, token)).toBe("partial out");
    expect(stripRunOutput("partial out\r\n", token)).toBe("partial out");
  });

  it("removes CSI, OSC/DCS strings, two-character ESC sequences and C0 controls except LF and tab", () => {
    const raw =
      "\x1b[32mco\x1b[mlor\x1b]2;title\x07\x1b]0;st\x1b\\\x1b>P\x07\b\x1b[3D\x1bPx\x1b\\a\tb\r\nc\x1b[?2004h\x07\x1b[H\x1e";
    expect(stripTerminalEscapes(raw)).toBe("colorPa\tb\nc");
    expect(stripRunOutput(raw)).toBe("colorPa\tb\nc");
  });

  it("interactive output drops the first line only when it is literally the typed command", () => {
    
    expect(stripRunOutput("hello\x1b[?2004l\r\nhello\r\n", undefined, "hello")).toBe("hello");
    expect(stripRunOutput("hello \r\nhello\r\n", undefined, "hello")).toBe("hello");
    expect(stripRunOutput("1\r\n2\r\n1\r\n2\r\n", undefined, "1\n2")).toBe("1\n2");
    
    expect(stripRunOutput("hello world\r\n", undefined, "hello")).toBe("hello world");
    expect(stripRunOutput(">>> hello\r\nhello\r\n", undefined, "hello")).toBe(">>> hello\nhello");
    expect(stripRunOutput("echo hello\r\n", undefined, "hello")).toBe("echo hello");
    expect(stripRunOutput("hello", undefined, "hello")).toBe("");
  });

  it("capOutput keeps the tail on a UTF-8 boundary", () => {
    const text = "ä".repeat(10_000);
    const capped = capOutput(text);
    expect(capped.truncated).toBe(true);
    expect(Buffer.byteLength(capped.output)).toBeLessThanOrEqual(MAX_OUTPUT_BYTES);
    expect(text.endsWith(capped.output)).toBe(true);
    expect(capOutput("short")).toEqual({ output: "short", truncated: false });
  });
});
