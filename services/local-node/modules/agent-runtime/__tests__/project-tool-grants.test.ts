import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { agentSessionRuntime } from "../session-runtime.js";
import { agentRuntimeRoutes } from "../../../transport/http/agent-runtime/index.js";
import { agentRuntimeStore } from "../session-store.js";
import { toolRegistry } from "../tool-registry.js";
import { permissionPolicy } from "../permission-policy.js";
import {
  grantProjectTool,
  hasProjectToolGrant,
  listProjectToolGrants,
  revokeProjectToolGrant,
  scopeGrantPatterns,
} from "../project-tool-grants.js";
import { applySessionPermissionUpdate } from "../session-permissions.js";
import { setSessionWorkspaceRoot, clearSessionWorkspaceRoot } from "../tools/workspace.js";
import { ensureSynaxAgentRegistered } from "../synax/index.js";
import { resetAgentRuntimeFixtures } from "./agent-runtime-fixtures.js";

let dir: string;
const sessions: string[] = [];
function create(projectId: string) {
  const session = agentSessionRuntime.create({
    projectId,
    profileId: "synax",
    prompt: "Grant verification",
    permissionTier: "boundary",
  });
  sessions.push(session.id);
  setSessionWorkspaceRoot(session.id, path.join(dir, "workspace"));
  return session.id;
}
function workspaceFile(name: string, content = "probe"): string {
  const target = path.join(dir, "workspace", name);
  fs.writeFileSync(target, content);
  return target;
}

beforeEach(async () => {
  await resetAgentRuntimeFixtures();
  ensureSynaxAgentRegistered();
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "synax-tool-grants-"));
  fs.mkdirSync(path.join(dir, "workspace"));
  fs.writeFileSync(path.join(dir, "outside-a.txt"), "alpha");
  fs.writeFileSync(path.join(dir, "outside-b.txt"), "bravo");
});
afterEach(() => {
  for (const id of sessions.splice(0)) clearSessionWorkspaceRoot(id);
  fs.rmSync(dir, { recursive: true, force: true });
});

it("scopes a shell approval to the command pattern it approved", async () => {
  const id = create("shell-scope-project");
  const write = (text: string) => `node -e "require('fs').writeFileSync('output.txt','${text}')"`;
  const first = await toolRegistry.execute(id, "bash", { command: write("first") });
  expect(first.permission).toMatchObject({ action: "ask", metadata: { allowedReplies: ["once", "always", "reject"] } });
  const approval = permissionPolicy.reply(id, first.permission!.id, "always");
  expect((await toolRegistry.resumePending(id, approval)).record.status).toBe("completed");
  expect(listProjectToolGrants("shell-scope-project").map((item) => item.patterns)).toEqual([["node"]]);

  const sameScope = await toolRegistry.execute(id, "bash", { command: write("second") });
  expect(sameScope.permission?.action).toBe("allow");
  expect(sameScope.record.status).toBe("completed");
  expect(fs.readFileSync(path.join(dir, "workspace", "output.txt"), "utf8").trim()).toBe("second");

  const otherCommand = await toolRegistry.execute(id, "bash", { command: "rm output.txt" });
  expect(otherCommand.permission?.action).toBe("ask");
  expect(hasProjectToolGrant(id, "file.read")).toBe(false);
});

it("never trades a network command for a project grant", async () => {
  const id = create("network-project");
  const request = await toolRegistry.execute(id, "bash", { command: "curl https://example.com" });
  expect(request.permission?.action).toBe("ask");
  expect(request.permission?.reason).toMatch(/Network access requires approval/);
  expect(request.permission?.metadata?.allowedReplies).toEqual(["once", "reject"]);

  
  expect(grantProjectTool(id, "bash", "pd_seed_network", ["curl"])).toBe(true);
  const again = await toolRegistry.execute(id, "bash", { command: "curl https://example.com" });
  expect(again.permission?.action).toBe("ask");
  expect(again.permission?.reason).toMatch(/Network access requires approval/);
});

it("never trades an external path approval for a project grant", async () => {
  const id = create("external-project");
  const outside = path.join(dir, "outside-a.txt");
  const request = await toolRegistry.execute(id, "file.read", { path: outside });
  expect(request.permission?.action).toBe("ask");
  expect(request.permission?.reason).toMatch(/outside the workspace/);
  expect(request.permission?.metadata?.allowedReplies).toEqual(["once", "reject"]);

  expect(grantProjectTool(id, "file.read", "pd_seed_external", [outside])).toBe(true);
  const again = await toolRegistry.execute(id, "file.read", { path: outside });
  expect(again.permission?.action).toBe("ask");
  expect(again.permission?.reason).toMatch(/outside the workspace/);
});

it("repeats a delete approval only for the approved target", async () => {
  const id = create("delete-scope-project");
  workspaceFile("one.txt", "1");
  workspaceFile("two.txt", "2");
  const first = await toolRegistry.execute(id, "file.delete", { path: "one.txt" });
  expect(first.permission?.action).toBe("ask");
  const approval = permissionPolicy.reply(id, first.permission!.id, "always");
  expect((await toolRegistry.resumePending(id, approval)).record.status).toBe("completed");

  workspaceFile("one.txt", "1");
  const sameTarget = await toolRegistry.execute(id, "file.delete", { path: "one.txt" });
  expect(sameTarget.permission?.action).toBe("allow");
  expect(sameTarget.record.status).toBe("completed");

  const otherTarget = await toolRegistry.execute(id, "file.delete", { path: "two.txt" });
  expect(otherTarget.permission?.action).toBe("ask");
  expect(fs.existsSync(path.join(dir, "workspace", "two.txt"))).toBe(true);
  expect(hasProjectToolGrant(id, "file.write")).toBe(false);
});

it("does not override explicit deny and revocation affects later requests", async () => {
  const id = create("deny-project");
  const target = workspaceFile("deny-target.txt");
  const first = await toolRegistry.execute(id, "file.delete", { path: "deny-target.txt" });
  const approved = permissionPolicy.reply(id, first.permission!.id, "always");
  expect(hasProjectToolGrant(id, "file.delete")).toBe(true);
  expect((await toolRegistry.resumePending(id, approved)).record.status).toBe("completed");

  workspaceFile("deny-target.txt");
  applySessionPermissionUpdate(id, { permissionOverrides: { delete: "deny" } });
  expect((await toolRegistry.execute(id, "file.delete", { path: "deny-target.txt" })).permission?.action).toBe("deny");

  applySessionPermissionUpdate(id, { permissionOverrides: {} });
  workspaceFile("deny-target.txt");
  const granted = await toolRegistry.execute(id, "file.delete", { path: "deny-target.txt" });
  expect(granted.permission?.action).toBe("allow");

  expect(revokeProjectToolGrant("deny-project", "file.delete")).toBe(true);
  expect(hasProjectToolGrant(id, "file.delete")).toBe(false);
  workspaceFile("deny-target.txt");
  expect((await toolRegistry.execute(id, "file.delete", { path: "deny-target.txt" })).permission?.action).toBe("ask");
  expect(fs.existsSync(target)).toBe(true);
});

it("does not run a newly granted pending tool after its grant has been revoked", async () => {
  const id = create("revoke-pending-project");
  workspaceFile("pending.txt");
  const request = await toolRegistry.execute(id, "file.delete", { path: "pending.txt" });
  const approval = permissionPolicy.reply(id, request.permission!.id, "always");
  expect(revokeProjectToolGrant("revoke-pending-project", "file.delete")).toBe(true);
  const result = await toolRegistry.resumePending(id, approval);
  expect(result.record.status).toBe("denied");
  expect(result.record.error).toMatch(/revoked/);
});

it("rechecks explicit restrictions before executing an approved pending request", async () => {
  const id = create("deny-pending-project");
  workspaceFile("deny-pending.txt");
  const request = await toolRegistry.execute(id, "file.delete", { path: "deny-pending.txt" });
  const approval = permissionPolicy.reply(id, request.permission!.id, "always");
  applySessionPermissionUpdate(id, { permissionOverrides: { delete: "deny" } });
  const result = await toolRegistry.resumePending(id, approval);
  expect(result.record.status).toBe("denied");
  expect(result.record.error).toMatch(/explicit permission restriction/);
});

it("exposes scoped project grants and revocation through the runtime API", async () => {
  const id = create("route-project");
  workspaceFile("routed.txt");
  const request = await toolRegistry.execute(id, "file.delete", { path: "routed.txt" });
  const response = await agentRuntimeRoutes.request(
    `/sessions/${id}/permissions/${request.permission!.id}/reply`,
    { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ reply: "always" }) },
  );
  expect(response.status).toBe(200);
  const list = await agentRuntimeRoutes.request("/projects/route-project/tool-grants");
  expect((await list.json() as { items: Array<{ toolId: string; patterns: string[] }> }).items)
    .toEqual([{ toolId: "file.delete", patterns: ["routed.txt"], permissionId: request.permission!.id, projectId: "route-project", createdAt: expect.any(String) }]);
  const revoke = await agentRuntimeRoutes.request("/projects/route-project/tool-grants/file.delete", { method: "DELETE" });
  expect(revoke.status).toBe(200);
  expect(listProjectToolGrants("route-project")).toEqual([]);
});

it("rejects a missing or forged tool call instead of persisting a grant", () => {
  const id = create("forged-project");
  const session = agentRuntimeStore.getSession(id);
  const request = permissionPolicy.evaluate({
    sessionId: id, category: "write", internalGate: "delete",
    rules: session.permissionRules,
    metadata: { toolId: "file.delete", args: { path: "forged.txt" } },
  });
  expect(request.action).toBe("ask");
  expect(() => permissionPolicy.reply(id, request.id, "always")).toThrow();
  expect(listProjectToolGrants("forged-project")).toEqual([]);
});

it("refuses a wildcard or empty scope instead of widening it to the whole tool", () => {
  const id = create("wildcard-project");
  expect(scopeGrantPatterns(["*", "", "  ", "echo", "echo"])).toEqual(["echo"]);
  expect(grantProjectTool(id, "bash", "pd_wildcard", ["*"])).toBe(false);
  expect(grantProjectTool(id, "bash", "pd_empty", [])).toBe(false);
  expect(hasProjectToolGrant(id, "bash")).toBe(false);
});
