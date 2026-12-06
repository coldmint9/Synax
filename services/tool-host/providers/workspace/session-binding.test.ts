







import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

describe("workspace session binding", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it("binds every project member as an equal workspace root", async () => {
    const base = mkdtempSync(path.join(tmpdir(), "synax-ws-binding-"));
    const data = path.join(base, "data");
    const primary = path.join(base, "primary");
    const member = path.join(base, "member");
    mkdirSync(data);
    mkdirSync(primary);
    mkdirSync(member);
    writeFileSync(
      path.join(data, "projects.json"),
      JSON.stringify([
        {
          id: "p1",
          name: "project",
          source: { kind: "host", localPath: primary },
          references: [{ id: "r1", name: "member", localPath: member }],
        },
      ]),
    );
    vi.stubEnv("DATA_ROOT", data);
    vi.resetModules();
    const binding = await import("./session-binding.js");
    const workspace = await import(
      "../../../local-node/modules/agent-runtime/tools/workspace.js"
    );

    binding.bindWorkspaceSession("s_members", primary);
    expect(workspace.tryGetSessionWorkspaceRoot("s_members")).toBeTruthy();
    expect(workspace.sessionWorkspaceDirectories("s_members")).toEqual(
      expect.arrayContaining([realpathSync(primary), realpathSync(member)]),
    );

    const { sandboxPolicy } = await import(
      "../../../local-node/modules/agent-runtime/sandbox/index.js"
    );
    writeFileSync(path.join(member, "member.txt"), "member");
    expect(() =>
      sandboxPolicy.validateToolArgs(
        "file.read",
        { path: path.join(member, "member.txt") },
        primary,
        "s_members",
      ),
    ).not.toThrow();

    binding.releaseWorkspaceSession("s_members");
    expect(workspace.tryGetSessionWorkspaceRoot("s_members")).toBeUndefined();
  });

  it("carries the unrestricted tier into the host sandbox", async () => {
    const base = mkdtempSync(path.join(tmpdir(), "synax-ws-unrestricted-"));
    const data = path.join(base, "data");
    const root = path.join(base, "workspace");
    const outside = path.join(base, "outside");
    mkdirSync(data);
    mkdirSync(root);
    mkdirSync(outside);
    writeFileSync(path.join(data, "projects.json"), JSON.stringify([]));
    const outsideFile = path.join(outside, "notes.txt");
    writeFileSync(outsideFile, "outside");
    vi.stubEnv("DATA_ROOT", data);
    vi.resetModules();
    const binding = await import("./session-binding.js");
    const { sandboxConfigForSession, sandboxPolicy } = await import(
      "../../../local-node/modules/agent-runtime/sandbox/index.js"
    );

    binding.bindWorkspaceSession("s_unrestricted", root, true);
    expect(sandboxConfigForSession("s_unrestricted").unrestricted).toBe(true);
    expect(() =>
      sandboxPolicy.validateToolArgs(
        "file.read",
        { path: outsideFile },
        root,
        "s_unrestricted",
      ),
    ).not.toThrow();

    
    binding.bindWorkspaceSession("s_unrestricted", root, false);
    expect(sandboxConfigForSession("s_unrestricted").unrestricted).toBe(false);
    expect(() =>
      sandboxPolicy.validateToolArgs(
        "file.read",
        { path: outsideFile },
        root,
        "s_unrestricted",
      ),
    ).toThrow(/workspace boundary/);

    binding.releaseWorkspaceSession("s_unrestricted");
    expect(sandboxConfigForSession("s_unrestricted").unrestricted).toBe(false);
  });
});
