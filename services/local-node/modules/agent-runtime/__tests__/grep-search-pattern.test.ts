import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { grepSearchTool, prepareGrepPattern } from "../tools/grep-search.js";
import * as ripgrep from "../tools/ripgrep.js";
import {
  clearSessionWorkspaceRoot,
  setSessionWorkspaceRoot,
} from "../tools/workspace.js";

const { runCommandMock } = vi.hoisted(() => ({ runCommandMock: vi.fn() }));


vi.mock("../tools/exec-async.js", () => ({ runCommand: runCommandMock }));

const roots: string[] = [];
const sessionId = "grep-pattern-test";

function useWorkspace(): void {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "synax-grep-pattern-"));
  roots.push(root);
  setSessionWorkspaceRoot(sessionId, root);
}

function rgResult(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    status: 1,
    stdout: "",
    stderr: "",
    timedOut: false,
    stoppedEarly: false,
    stdoutTruncated: false,
    ...overrides,
  };
}

function lastRgArgs(): string[] {
  const calls = runCommandMock.mock.calls;
  const call = calls[calls.length - 1] as [string, string[]] | undefined;
  expect(call).toBeTruthy();
  return call?.[1] ?? [];
}

afterEach(() => {
  vi.restoreAllMocks();
  runCommandMock.mockReset();
  clearSessionWorkspaceRoot(sessionId);
  for (const root of roots.splice(0))
    fs.rmSync(root, { recursive: true, force: true });
});

describe("prepareGrepPattern", () => {
  it("leaves a single-line query and the requested mode untouched", () => {
    expect(prepareGrepPattern("needle")).toEqual({
      query: "needle",
      multiline: false,
    });
    expect(prepareGrepPattern("needle", { regex: true })).toEqual({
      query: "needle",
      multiline: false,
    });
  });

  it("drops a pasted trailing line break without requiring multiline", () => {
    expect(prepareGrepPattern("needle\n")).toEqual({
      query: "needle",
      multiline: false,
    });
    expect(prepareGrepPattern("needle\r\n\r\n")).toEqual({
      query: "needle",
      multiline: false,
    });
  });

  it("normalises CRLF and enables multiline for a pattern that spans lines", () => {
    expect(prepareGrepPattern("alpha\r\nbeta\r\n")).toEqual({
      query: "alpha\nbeta",
      multiline: true,
    });
  });

  it("enables multiline for a regex newline escape but not for fixed text", () => {
    expect(prepareGrepPattern("alpha\\nbeta", { regex: true })).toEqual({
      query: "alpha\\nbeta",
      multiline: true,
    });
    expect(prepareGrepPattern("alpha\\nbeta")).toEqual({
      query: "alpha\\nbeta",
      multiline: false,
    });
  });

  it("honours an explicit multiline request", () => {
    expect(prepareGrepPattern("needle", { multiline: true })).toEqual({
      query: "needle",
      multiline: true,
    });
  });

  it("reduces a query made only of line breaks to an empty pattern", () => {
    expect(prepareGrepPattern("\n\n")).toEqual({ query: "", multiline: false });
  });
});

describe("grep.search query escaping", () => {
  it("searches a multi-line query with --multiline", async () => {
    useWorkspace();
    vi.spyOn(ripgrep, "resolveRipgrep").mockResolvedValue("/usr/bin/rg");
    runCommandMock.mockResolvedValue(rgResult());

    const result = await grepSearchTool.execute({
      sessionId,
      args: { query: "alpha\nbeta\n" },
    } as never);

    const args = lastRgArgs();
    expect(args).toContain("--multiline");
    expect(args.slice(-3)).toEqual(["--", "alpha\nbeta", "."]);
    expect(result.result).toMatchObject({
      query: "alpha\nbeta",
      status: "complete",
    });
  });

  it("rejects a query that is only line breaks before touching ripgrep", async () => {
    useWorkspace();
    const probe = vi.spyOn(ripgrep, "resolveRipgrep");

    
    expect(() =>
      grepSearchTool.execute({ sessionId, args: { query: "\n" } } as never),
    ).toThrow(/only line breaks/);
    expect(probe).not.toHaveBeenCalled();
  });

  it("points a rejected multiline pattern at the query, not the installation", async () => {
    useWorkspace();
    vi.spyOn(ripgrep, "resolveRipgrep").mockResolvedValue("/usr/bin/rg");
    runCommandMock.mockResolvedValue(
      rgResult({
        status: 2,
        stderr:
          'rg: the literal "\\n" is not allowed in a regex\n\nConsider enabling multiline mode with the --multiline flag (or -U for short).',
      }),
    );

    let error: unknown;
    try {
      await grepSearchTool.execute({ sessionId, args: { query: "alpha" } } as never);
    } catch (caught) {
      error = caught;
    }

    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toContain("multiline: true");
    expect((error as Error).message).not.toMatch(/install/i);
  });

  it("names an invalid glob instead of the bundled binary", async () => {
    useWorkspace();
    vi.spyOn(ripgrep, "resolveRipgrep").mockResolvedValue("/usr/bin/rg");
    runCommandMock.mockResolvedValue(
      rgResult({
        status: 2,
        stderr: "error parsing glob 'a[[': unclosed character class; missing ']'",
      }),
    );

    let error: unknown;
    try {
      await grepSearchTool.execute({
        sessionId,
        args: { query: "alpha", filePattern: "a[[" },
      } as never);
    } catch (caught) {
      error = caught;
    }

    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toMatch(/glob/i);
    expect((error as Error).message).not.toMatch(/install/i);
  });
});
