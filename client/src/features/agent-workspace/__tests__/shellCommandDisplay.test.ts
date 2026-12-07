import { describe, expect, it } from "vitest";
import { shellCommandDisplay } from "../shellCommandDisplay";

describe("shell command rows", () => {
  it("drops the absolute directory step that opens a chained command", () => {
    expect(shellCommandDisplay("cd /Users/developer/workspace/Synax && git status --porcelain"))
      .toBe("git status --porcelain");
  });

  it("drops quoted paths, home paths and repeated steps", () => {
    expect(shellCommandDisplay('cd "/Users/developer/workspace/My Repo" && ls')).toBe("ls");
    expect(shellCommandDisplay("cd /repo && cd ~/repo && pnpm test")).toBe("pnpm test");
  });

  it("accepts a newline, a semicolon or a line continuation as the separator", () => {
    expect(shellCommandDisplay("cd /repo\nrm -f a.ts")).toBe("rm -f a.ts");
    expect(shellCommandDisplay("cd /repo; npm run lint")).toBe("npm run lint");
    expect(shellCommandDisplay("cd /repo && \\\n  npm test")).toBe("npm test");
  });

  it("keeps a relative step that states where the command runs", () => {
    expect(shellCommandDisplay("cd client && pnpm test")).toBe("cd client && pnpm test");
  });

  it("keeps a command that only moves into a directory", () => {
    expect(shellCommandDisplay("cd /repo")).toBe("cd /repo");
    expect(shellCommandDisplay("cd /repo && ")).toBe("cd /repo && ");
  });

  it("leaves a pipe, prose and commands without a directory step untouched", () => {
    expect(shellCommandDisplay("cd /repo | cat")).toBe("cd /repo | cat");
    expect(shellCommandDisplay("git status --porcelain")).toBe("git status --porcelain");
    expect(shellCommandDisplay("rg -n 'cd /repo && x' client/src")).toBe("rg -n 'cd /repo && x' client/src");
    expect(shellCommandDisplay("")).toBe("");
  });
});
