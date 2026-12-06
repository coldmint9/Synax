import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TerminalUseError } from "../errors.js";
import { requireExecutable, resolveExecutable } from "./executable.js";

afterEach(() => vi.unstubAllEnvs());

describe.skipIf(process.platform === "win32")("resolveExecutable (POSIX)", () => {
  it("finds a bare name on PATH and returns its real path", () => {
    const resolved = resolveExecutable("sh");
    expect(resolved).toMatch(/\/sh$/);
    fs.accessSync(resolved!, fs.constants.X_OK);
    expect(resolveExecutable("/bin/sh")).toBe(fs.realpathSync("/bin/sh"));
  });

  it("reports a directory or a non-executable file as PROFILES_UNAVAILABLE", () => {
    const file = path.join(os.tmpdir(), `terminal-use-not-exec-${process.pid}`);
    fs.writeFileSync(file, "#!/bin/sh\n");
    fs.chmodSync(file, 0o644);
    try {
      const error = (() => {
        try {
          requireExecutable(file);
        } catch (caught) {
          return caught as TerminalUseError;
        }
      })();
      expect(error).toBeInstanceOf(TerminalUseError);
      expect(error).toMatchObject({ code: "PROFILES_UNAVAILABLE", status: 503, details: { executable: file } });
    } finally {
      fs.rmSync(file, { force: true });
    }
    expect(() => requireExecutable(os.tmpdir())).toThrow(TerminalUseError);
  });
});

describe("resolveExecutable (any platform)", () => {
  it("ignores relative PATH entries and relative command paths", () => {
    vi.stubEnv("PATH", `relative/dir${path.delimiter}${os.tmpdir()}`);
    expect(resolveExecutable("sh")).toBeUndefined();
    expect(resolveExecutable("./sh")).toBeUndefined();
    expect(resolveExecutable("definitely-missing-binary-xyz")).toBeUndefined();
  });
});

describe("requireExecutable", () => {
  it("validates the resolved file through the terminal shell rule", () => {
    const missing = path.join(os.tmpdir(), "definitely-missing-binary-xyz");
    expect(() => requireExecutable(missing)).toThrow(
      expect.objectContaining({ code: "PROFILES_UNAVAILABLE", details: { executable: missing } }),
    );
    if (process.platform !== "win32") expect(requireExecutable("sh")).toMatch(/\/sh$/);
  });
});
