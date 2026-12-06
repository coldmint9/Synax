import { describe, expect, it } from "vitest";
import {
  SHELL_OUTPUT_MAX_CHARS,
  SHELL_OUTPUT_MAX_LINES,
  shellCommandFromInput,
  shellOutputFromResult,
  truncateShellOutput,
} from "../shellCommandIo";

describe("shellCommandFromInput", () => {
  it("extracts the command and drops actionTitle wrapping", () => {
    expect(
      shellCommandFromInput(
        JSON.stringify({ actionTitle: "跑 lint", command: "npm run lint:client" }),
      ),
    ).toBe("npm run lint:client");
  });

  it("joins argv and leaves a raw command alone", () => {
    expect(shellCommandFromInput(JSON.stringify({ argv: ["rg", "-n", "error"] }))).toBe(
      "rg -n error",
    );
    expect(shellCommandFromInput("wc -l src/file.ts")).toBe("wc -l src/file.ts");
  });
});

describe("shellOutputFromResult", () => {
  it("prefers stdout and stderr over a bash display summary", () => {
    expect(
      shellOutputFromResult("bash (exit 0): npm run lint:client", {
        stdout: "8:12 warning Unexpected any\n",
        stderr: "",
        exitCode: 0,
        displaySummary: "bash (exit 0): npm run lint:client",
      }),
    ).toBe("8:12 warning Unexpected any\n");
  });

  it("parses JSON summaries and ignores the exit wrapper when that is all we have", () => {
    expect(
      shellOutputFromResult(
        JSON.stringify({ stdout: "ok\n", stderr: "warn\n", exitCode: 0 }),
      ),
    ).toBe("ok\nwarn\n");
    expect(shellOutputFromResult("bash (exit 1): bad cmd")).toBe("");
    expect(shellOutputFromResult("result-opened-live")).toBe("result-opened-live");
  });
});

describe("truncateShellOutput", () => {
  it("caps long output by line and by character count", () => {
    const many = Array.from({ length: SHELL_OUTPUT_MAX_LINES + 5 }, (_, i) => `line-${i}`).join(
      "\n",
    );
    const byLines = truncateShellOutput(many);
    expect(byLines.truncated).toBe(true);
    expect(byLines.shownLines).toBe(SHELL_OUTPUT_MAX_LINES);
    expect(byLines.totalLines).toBe(SHELL_OUTPUT_MAX_LINES + 5);
    expect(byLines.text.split("\n")).toHaveLength(SHELL_OUTPUT_MAX_LINES);

    const long = "x".repeat(SHELL_OUTPUT_MAX_CHARS + 80);
    const byChars = truncateShellOutput(long);
    expect(byChars.truncated).toBe(true);
    expect(byChars.text.length).toBe(SHELL_OUTPUT_MAX_CHARS);
  });
});
