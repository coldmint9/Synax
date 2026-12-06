import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { ProjectWorkspaceRoot } from "../../../modules/project-workspace.js";

const isolation = vi.hoisted(() => ({ dataRoot: "" }));

vi.mock("../../../infrastructure/runtime/env.js", async (importOriginal) => {
  const actual = await importOriginal<
    typeof import("../../../infrastructure/runtime/env.js")
  >();
  return {
    ...actual,
    get DATA_ROOT() {
      if (!isolation.dataRoot) throw new Error("DATA_ROOT not initialized");
      return isolation.dataRoot;
    },
  };
});
vi.mock("../../../infrastructure/llm-runtime/provider-check.js", () => ({
  assertLlmProviderConfigured: vi.fn(),
}));

type Routes = typeof import("../projects.js");
type AgentRoutes = typeof import("../agent-runtime/index.js");

let projectRoutes: Routes["projectRoutes"];
let agentRuntimeRoutes: AgentRoutes["agentRuntimeRoutes"];
let workspaceRoot: string;
let alpha: string;
let beta: string;

function initRepository(directory: string): void {
  const git = (...args: string[]) =>
    execFileSync("git", ["-C", directory, ...args], {
      stdio: "ignore",
      env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null" },
    });
  git("init", "--quiet", "--initial-branch=main");
  git("config", "user.email", "e2e@example.com");
  git("config", "user.name", "E2E");
  fs.writeFileSync(path.join(directory, "README.md"), `${path.basename(directory)}\n`);
  git("add", "README.md");
  git("commit", "--quiet", "-m", "init");
}

interface Requestable {
  request: (input: string, init?: RequestInit) => Response | Promise<Response>;
}

async function post(routes: Requestable, url: string, body: unknown) {
  return await routes.request(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

beforeAll(async () => {
  workspaceRoot = fs.mkdtempSync(path.join(os.tmpdir(), "synax-members-e2e-"));
  isolation.dataRoot = path.join(workspaceRoot, "data");
  fs.mkdirSync(isolation.dataRoot, { recursive: true });
  alpha = path.join(workspaceRoot, "alpha");
  beta = path.join(workspaceRoot, "beta");
  fs.mkdirSync(alpha, { recursive: true });
  fs.mkdirSync(beta, { recursive: true });
  alpha = fs.realpathSync(alpha);
  beta = fs.realpathSync(beta);
  for (const directory of [alpha, beta]) initRepository(directory);
  fs.writeFileSync(path.join(alpha, "alpha.txt"), "alpha\n");
  fs.writeFileSync(path.join(beta, "beta.txt"), "beta\n");

  vi.resetModules();
  const { resetAgentRuntimeFixtures } = await import(
    "../../../modules/agent-runtime/__tests__/agent-runtime-fixtures.js"
  );
  await resetAgentRuntimeFixtures();
  ({ projectRoutes } = await import("../projects.js"));
  ({ agentRuntimeRoutes } = await import("../agent-runtime/index.js"));
}, 60_000);

afterAll(() => {
  fs.rmSync(workspaceRoot, { recursive: true, force: true });
});

describe("workspace members end to end", () => {
  it("starts a session in the selected member and keeps every member equal through removal", async () => {
    
    const createdResponse = await post(projectRoutes, "/workspaces", {
      name: "Members E2E",
      roots: [
        { localPath: alpha, name: "Alpha" },
        { localPath: beta, name: "Beta" },
      ],
    });
    expect(createdResponse.status).toBe(201);
    const created = (await createdResponse.json()) as {
      project: { id: string };
      roots: ProjectWorkspaceRoot[];
    };
    const projectId = created.project.id;
    const [alphaMember, betaMember] = created.roots;
    expect(created.roots.map((root) => root.path)).toEqual([alpha, beta]);
    expect(created.roots.map((root) => root.name)).toEqual(["Alpha", "Beta"]);
    for (const root of created.roots) expect(root).not.toHaveProperty("role");

    
    const sessionResponse = await post(agentRuntimeRoutes, "/sessions", {
      projectId,
      profileId: "executor",
      prompt: "Verify workspace members",
      backendId: "native",
      permissionTier: "unrestricted",
      gitWorkspace: { kind: "default", rootId: betaMember.id },
    });
    const sessionBody = await sessionResponse.text();
    expect(sessionResponse.status, sessionBody).toBe(201);
    const createdSession = JSON.parse(sessionBody) as {
      session: { id: string };
    };
    const sessionId = createdSession.session.id;

    const rootsResponse = await agentRuntimeRoutes.request(
      `/sessions/${sessionId}/environment/roots`,
    );
    expect(rootsResponse.status).toBe(200);
    const environment = (await rootsResponse.json()) as {
      workspacePath: string;
      repositories: Array<{ rootId: string; name: string; workspacePath: string; status: string }>;
    };
    expect(environment.workspacePath).toBe(beta);
    expect(environment.repositories.map((root) => [root.rootId, root.workspacePath])).toEqual([
      [betaMember.id, beta],
      [alphaMember.id, alpha],
    ]);

    
    interface SessionState {
      sessionMetadata?: {
        gitWorkspace?: { rootId?: string };
        backend?: { executionRootId?: string };
      };
    }
    const sessionDetail = (await (
      await agentRuntimeRoutes.request(`/sessions/${sessionId}`)
    ).json()) as { session?: SessionState } & SessionState;
    const sessionState: SessionState = sessionDetail.session ?? sessionDetail;
    expect(sessionState?.sessionMetadata?.gitWorkspace?.rootId).toBe(betaMember.id);
    expect(sessionState?.sessionMetadata?.backend?.executionRootId).toBe(betaMember.id);
    for (const repository of environment.repositories)
      expect(repository).not.toHaveProperty("role");

    
    const { toolRegistry } = await import(
      "../../../modules/agent-runtime/tool-registry.js"
    );
    for (const file of [path.join(beta, "beta.txt"), path.join(alpha, "alpha.txt")]) {
      const result = await toolRegistry.execute(sessionId, "file.read", { path: file });
      expect(result.record.status, result.record.error ?? "").toBe("completed");
    }

    
    for (const target of [path.join(beta, "written-beta.txt"), path.join(alpha, "written-alpha.txt")]) {
      const result = await toolRegistry.execute(sessionId, "file.write", {
        path: target,
        content: "written\n",
      });
      expect(result.record.status, result.record.error ?? "").toBe("completed");
    }
    expect(fs.readFileSync(path.join(alpha, "written-alpha.txt"), "utf8")).toBe("written\n");

    
    const removeResponse = await projectRoutes.request(
      `/${projectId}/references/${alphaMember.id}`,
      { method: "DELETE" },
    );
    expect(removeResponse.status).toBe(200);
    const afterRemoval = (await removeResponse.json()) as { roots: ProjectWorkspaceRoot[] };
    expect(afterRemoval.roots).toEqual([
      { id: betaMember.id, name: "Beta", path: beta, status: "available" },
    ]);

    
    const nextResponse = await post(agentRuntimeRoutes, "/sessions", {
      projectId,
      profileId: "executor",
      prompt: "Verify remaining member",
      backendId: "native",
    });
    expect(nextResponse.status).toBe(201);
    const nextSession = (await nextResponse.json()) as { session: { id: string } };
    const nextRoots = (await (
      await agentRuntimeRoutes.request(`/sessions/${nextSession.session.id}/environment/roots`)
    ).json()) as { workspacePath: string; repositories: Array<{ rootId: string }> };
    expect(nextRoots.workspacePath).toBe(beta);
    expect(nextRoots.repositories.map((root) => root.rootId)).toEqual([betaMember.id]);

    
    const removedRead = await toolRegistry.execute(nextSession.session.id, "file.read", {
      path: path.join(alpha, "alpha.txt"),
    });
    expect(removedRead.record.status, removedRead.record.error ?? "").toBe("denied");
    expect(removedRead.record.error ?? "").toMatch(/workspace|scope/i);

    
    const lastRemoval = await projectRoutes.request(
      `/${projectId}/references/${betaMember.id}`,
      { method: "DELETE" },
    );
    expect(lastRemoval.status).toBe(400);
    expect(await lastRemoval.json()).toMatchObject({
      error: "A workspace needs at least one directory.",
    });

    const legacyDefault = await projectRoutes.request(`/${projectId}/primary-root`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ rootId: betaMember.id }),
    });
    expect(legacyDefault.status).toBe(404);
  }, 60_000);
});
