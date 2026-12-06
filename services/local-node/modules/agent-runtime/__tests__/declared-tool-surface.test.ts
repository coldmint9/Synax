import { describe, expect, it } from "vitest";
import { toModelToolName } from "../loop-ai-tools.js";
import {
  LOCAL_GATEWAY_DEFAULT_TOOL_IDS,
  TOOL_PLACEMENTS,
  declaredToolRoute,
  executableRouteFor,
  executableToolDeclarations,
  executableToolSet,
  placementFor,
  type ExecutableToolSet,
} from "../tool-placement.js";
import {
  isDiscoverableHostToolName,
  staticHostToolNames,
} from "../../../../tool-host/static-catalog.js";


function localExecutables(): ExecutableToolSet {
  return executableToolSet({
    localClient: true,
    delegatedToken: false,
    gatewayCallback: true,
    gatewayTools: new Set(LOCAL_GATEWAY_DEFAULT_TOOL_IDS),
  });
}


function preparedTools(): Array<{ name: string; runtimeName: string }> {
  return Object.keys(TOOL_PLACEMENTS).map((id) => ({
    name: toModelToolName(id, true),
    runtimeName: id,
  }));
}


function gatewayNames(executable: ExecutableToolSet): Set<string> {
  return new Set(
    [...executable.gateway].flatMap((id) => [id, toModelToolName(id, true)]),
  );
}

describe("declared tool surface", () => {
  it("declares only names an executor serves", () => {
    const executable = localExecutables();
    const declared = executableToolDeclarations(preparedTools(), executable);
    const gateway = gatewayNames(executable);
    for (const tool of declared) {
      const served =
        executable.native.has(tool.name) ||
        executable.host.has(tool.name) ||
        gateway.has(tool.name) ||
        executable.hostDiscovered(tool.runtimeName);
      expect(served, `${tool.runtimeName} -> ${tool.name}`).toBe(true);
    }
  });

  it("never declares a tool with no executor", () => {
    const declared = new Set(
      executableToolDeclarations(preparedTools(), localExecutables()).map(
        (tool) => tool.runtimeName,
      ),
    );
    for (const id of [
      "design.preview",
      "design.read",
      "design.transition",
      "design.write",
      "file.generate",
      "media.generate",
      "media.speak",
      "media.transcribe",
      "media.video",
      "verification.run",
      "worktree.create",
      "worktree.list",
      "worktree.remove",
      "worktree.select",
    ])
      expect(declared.has(id), id).toBe(false);

    
    expect(declared.has("file.write")).toBe(true);
    expect(declared.has("file.delete")).toBe(true);
    expect(executableRouteFor("file.write", localExecutables())).toBe("rpc");
    expect(executableRouteFor("file.delete", localExecutables())).toBe("rpc");
    
    
    expect(declared.has("office.extract")).toBe(true);
    expect(declared.has("media.read")).toBe(true);
    expect(executableRouteFor("office.extract", localExecutables())).toBe("rpc");
    expect(executableRouteFor("media.read", localExecutables())).toBe("rpc");
    expect(staticHostToolNames()).toContain("file.write");
    
    
    
    expect(staticHostToolNames()).toContain("command.manage");
    expect(declared.has("command.manage")).toBe(true);
    expect(isDiscoverableHostToolName("file.write")).toBe(false);
    
    
    
    for (const id of [
      "agent.discover",
      "agent.execute",
      "code.result",
      "code.run",
      "code.tools",
      "code.wait",
      "mcp.disable",
      "mcp.enable",
      "mcp.inspect",
      "mcp.invoke",
      "mcp.list",
      "skill.load",
    ]) {
      expect(placementFor(id), id).toBe("authority");
      expect(executableRouteFor(id, localExecutables()), id).toBe("rpc");
      expect(declared.has(id), id).toBe(true);
    }
  });

  it("routes file.write and file.delete through the host", () => {
    expect(placementFor("file.write")).toBe("kernel");
    expect(placementFor("file.delete")).toBe("kernel");
    expect(declaredToolRoute("file.write", "file.write")).toBe("rpc");
    expect(declaredToolRoute("file_write", "file.write")).toBe("rpc");
    expect(declaredToolRoute("file.delete", "file.delete")).toBe("rpc");
    expect(declaredToolRoute("file_delete", "file.delete")).toBe("rpc");

    const executable = localExecutables();
    expect(executableRouteFor("file.write", executable)).toBe("rpc");
    expect(executableRouteFor("file.delete", executable)).toBe("rpc");
  });

  it("keeps the host's model-facing name and the native id as prepared", () => {
    const executable = localExecutables();
    expect(
      executableToolDeclarations(
        [{ name: "file_write", runtimeName: "file.write" }],
        executable,
      ),
    ).toEqual([{ name: "file_write", runtimeName: "file.write" }]);
    
    const [echo] = executableToolDeclarations(
      [{ name: "echo", runtimeName: "echo" }],
      executable,
    );
    expect(echo).toEqual({ name: "echo", runtimeName: "echo" });
    expect(declaredToolRoute(echo.name, echo.runtimeName)).toBe("native");
  });

  it("declares the composed super, memory and closeout tools on the local default", () => {
    const executable = localExecutables();
    const declared = new Set(
      executableToolDeclarations(preparedTools(), executable).map(
        (tool) => tool.runtimeName,
      ),
    );
    for (const id of [
      "super.plan",
      "super.message",
      "super.close",
      "super.clear",
      "memory.read",
      "memory.write",
      "closeout.report",
    ]) {
      expect(placementFor(id), id).toBe("authority");
      expect(executableRouteFor(id, executable), id).toBe("rpc");
      expect(declared.has(id), id).toBe(true);
    }
  });

  it("drops a tool whose runtime id has no executor under any declared name", () => {
    const executable = localExecutables();
    expect(
      executableToolDeclarations(
        [{ name: "project_only_tool", runtimeName: "project_only_tool" }],
        executable,
      ),
    ).toEqual([]);
    expect(executableRouteFor("design.preview", executable)).toBeNull();
    expect(executableRouteFor("worktree.select", executable)).toBeNull();
  });
});
