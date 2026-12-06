import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { systemTerminalShell } from "../../../infrastructure/terminals/terminal-shell.js";
import { TerminalUseError } from "../errors.js";
import { containerProfile, parseContainerTarget } from "./container.js";
import { localShellProfile } from "./local-shell.js";
import { programProfile } from "./program.js";
import { sshProfile, validateSshTarget } from "./ssh.js";
import { terminalTransportProfiles, transportProfile } from "./index.js";

const mocks = vi.hoisted(() => ({
  missing: new Set<string>(),
  resolved: [] as string[],
}));


vi.mock("./executable.js", () => ({
  requireExecutable: (command: string) => {
    mocks.resolved.push(command);
    if (mocks.missing.has(command))
      throw new TerminalUseError("PROFILES_UNAVAILABLE", `${command} is not installed.`, 503, { executable: command });
    return `/opt/bin/${path.basename(command)}`;
  },
}));

afterEach(() => {
  mocks.missing.clear();
  mocks.resolved = [];
});

const code = (error: unknown) => (error as TerminalUseError).code;

describe("transport registry", () => {
  it("ships local-shell, ssh, container and program in P1", () => {
    expect(terminalTransportProfiles.map((profile) => profile.id)).toEqual(["local-shell", "ssh", "container", "program"]);
    expect(transportProfile("program")).toBe(programProfile);
  });

  it("answers wsl and service with TRANSPORT_UNSUPPORTED (501)", () => {
    for (const id of ["wsl", "service"] as const) {
      const error = (() => {
        try {
          transportProfile(id);
        } catch (caught) {
          return caught as TerminalUseError;
        }
      })();
      expect(error).toBeInstanceOf(TerminalUseError);
      expect(error).toMatchObject({ code: "TRANSPORT_UNSUPPORTED", status: 501, details: { transport: id } });
    }
  });
});

describe("local-shell", () => {
  it("runs the user's login shell with -l in the requested cwd", async () => {
    const launch = await localShellProfile.build({
      transport: "local-shell",
      cwd: os.tmpdir(),
      env: { FOO: "bar" },
      title: "  ",
    });
    expect(launch.shell).toBe(`/opt/bin/${path.basename(systemTerminalShell())}`);
    expect(launch.shellArgs).toEqual(["-l"]);
    expect(launch.cwd).toBe(os.tmpdir());
    expect(launch.env).toEqual({ FOO: "bar" });
    expect(launch.title).toBe("Local shell");
    expect(localShellProfile).toMatchObject({ drivability: "structured" });
    expect(localShellProfile.capabilities).toMatchObject({ tty: true, resize: true, sentinel: true, secretSinks: [], multiplex: false });
  });
});

describe("ssh", () => {
  it("launches ssh -tt <target> with strict host key checking and never accept-new", async () => {
    const launch = await sshProfile.build({ transport: "ssh", target: " ops@web-01.example " });
    expect(mocks.resolved).toEqual(["ssh"]);
    expect(launch.shellArgs).toEqual(["-o", "StrictHostKeyChecking=yes", "-tt", "ops@web-01.example"]);
    expect(launch.shellArgs.join(" ")).not.toMatch(/accept-new|StrictHostKeyChecking=no/i);
    expect(launch.title).toBe("ops@web-01.example");
    expect(launch.subtitle).toBe("ssh · ops@web-01.example");
    expect(sshProfile.capabilities).toMatchObject({
      sentinel: true,
      secretSinks: ["stdin"],
      promptHints: expect.arrayContaining(["password:"]),
    });
    expect(sshProfile.drivability).toBe("structured");
  });

  it("rejects option-like, whitespace and control-character targets", () => {
    for (const bad of ["-oProxyCommand=touch /tmp/pwned", "-V", "user@host -oX", "user@host\textra", "", "   ", "a\u0000b"])
      expect(() => validateSshTarget(bad), JSON.stringify(bad)).toThrow(TerminalUseError);
    expect(code((() => { try { validateSshTarget("-oProxyCommand=x"); } catch (e) { return e; } })())).toBe("INVALID_INPUT");
    expect(() => validateSshTarget("-oProxyCommand=x")).toThrow(/must not start with "-"/);
    expect(() => validateSshTarget("a b")).toThrow(/whitespace/);
    expect(() => sshProfile.build({ transport: "ssh" })).toThrow(/requires a target/);
    expect(validateSshTarget("web-01")).toBe("web-01");
    expect(validateSshTarget("ops@10.0.8.12")).toBe("ops@10.0.8.12");
  });

  it("is unavailable when ssh is not installed", () => {
    mocks.missing.add("ssh");
    expect(() => sshProfile.build({ transport: "ssh", target: "web-01" })).toThrow(TerminalUseError);
    try {
      sshProfile.build({ transport: "ssh", target: "web-01" });
    } catch (error) {
      expect(error).toMatchObject({ code: "PROFILES_UNAVAILABLE", status: 503, details: { executable: "ssh" } });
    }
  });
});

describe("container", () => {
  it("parses docker by default, kubectl via prefix", () => {
    expect(parseContainerTarget("web-01")).toEqual({ runtime: "docker", name: "web-01" });
    expect(parseContainerTarget("docker:web-01")).toEqual({ runtime: "docker", name: "web-01" });
    expect(parseContainerTarget("kubectl:pod-1")).toEqual({ runtime: "kubectl", name: "pod-1" });
    expect(parseContainerTarget("k8s:pod-1")).toEqual({ runtime: "kubectl", name: "pod-1" });
    for (const bad of ["", "-x", "two words", "docker:", "docker:-x"])
      expect(() => parseContainerTarget(bad), JSON.stringify(bad)).toThrow(TerminalUseError);
  });

  it("runs docker exec -it <name> <command> with sh as the default command", async () => {
    const launch = await containerProfile.build({ transport: "container", target: "web-01" });
    expect(launch).toMatchObject({ shell: "/opt/bin/docker", shellArgs: ["exec", "-it", "web-01", "sh"], title: "web-01", subtitle: "docker · web-01" });
    expect((await containerProfile.build({ transport: "container", target: "docker:web-01", argv: ["bash", "-l"] })).shellArgs).toEqual([
      "exec",
      "-it",
      "web-01",
      "bash",
      "-l",
    ]);
  });

  it("runs kubectl exec -it <pod> -- <command>", async () => {
    const launch = await containerProfile.build({ transport: "container", target: "kubectl:pod-1", argv: ["bash"] });
    expect(launch).toMatchObject({ shell: "/opt/bin/kubectl", shellArgs: ["exec", "-it", "pod-1", "--", "bash"], subtitle: "kubectl · pod-1" });
  });

  it("declares a structured, sentinel-capable shell and rejects NUL in argv", () => {
    expect(containerProfile.capabilities).toMatchObject({ sentinel: true, secretSinks: ["stdin"] });
    expect(containerProfile.drivability).toBe("structured");
    expect(() => containerProfile.build({ transport: "container", target: "web-01", argv: ["sh\u0000"] })).toThrow(TerminalUseError);
    mocks.missing.add("docker");
    expect(() => containerProfile.build({ transport: "container", target: "web-01" })).toThrow(/not installed/);
  });
});

describe("program", () => {
  it("runs argv as-is, interactive, without sentinel, secrets via env/stdin", async () => {
    const launch = await programProfile.build({ transport: "program", argv: ["psql", "-U", "postgres"], cwd: os.tmpdir(), env: { PGPASSWORD: "x" } });
    expect(launch).toEqual({
      shell: "/opt/bin/psql",
      shellArgs: ["-U", "postgres"],
      cwd: os.tmpdir(),
      env: { PGPASSWORD: "x" },
      title: "psql",
      subtitle: "psql -U postgres",
    });
    expect(programProfile.drivability).toBe("interactive");
    expect(programProfile.capabilities).toMatchObject({ sentinel: false, secretSinks: ["env", "stdin"], tty: true, resize: true });
    expect((await programProfile.build({ transport: "program", argv: ["python3", "-i"], title: "REPL" })).title).toBe("REPL");
  });

  it("validates argv shape and the executable", () => {
    expect(() => programProfile.build({ transport: "program" })).toThrow(/requires argv/);
    expect(() => programProfile.build({ transport: "program", argv: [] })).toThrow(/requires argv/);
    expect(() => programProfile.build({ transport: "program", argv: [""] })).toThrow(/1–4096/);
    expect(() => programProfile.build({ transport: "program", argv: ["a", "b\u0000"] })).toThrow(/NUL/);
    expect(() => programProfile.build({ transport: "program", argv: Array.from({ length: 65 }, () => "x") })).toThrow(/at most 64/);
    expect(() => programProfile.build({ transport: "program", argv: ["x".repeat(4097)] })).toThrow(/1–4096/);
    mocks.missing.add("definitely-missing-binary");
    expect(() => programProfile.build({ transport: "program", argv: ["definitely-missing-binary"] })).toThrow(/not installed/);
  });
});
