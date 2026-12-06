import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const workspace = vi.hoisted(() => ({ root: "" }));


vi.mock("../../../modules/agent-runtime/tools/workspace.js", () => ({
  resolveRegisteredProjectWorkDir: (projectId: string) => {
    if (projectId !== "project-alpha")
      throw new Error("The project has no registered workspace.");
    return workspace.root;
  },
}));

const { workspaceSearchRoutes } = await import("../workspace-search.js");

async function search(projectId: string, query: string, extra = "") {
  return workspaceSearchRoutes.request(
    `http://localhost/${projectId}/search/files?${new URLSearchParams({ q: query }).toString()}${extra}`,
  );
}

beforeAll(async () => {
  workspace.root = await mkdtemp(path.join(os.tmpdir(), "synax-search-route-"));
  await mkdir(path.join(workspace.root, "src"), { recursive: true });
  await writeFile(
    path.join(workspace.root, "src/search.ts"),
    "export const palette = 'search entry';\n",
  );
});

afterAll(async () => {
  if (workspace.root) await rm(workspace.root, { recursive: true, force: true });
});

describe("GET /:projectId/search/files", () => {
  it("answers file matches for a registered workspace", async () => {
    const response = await search("project-alpha", "search entry");
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      query: string;
      items: Array<{ path: string; line: number; preview: string }>;
    };
    expect(body.query).toBe("search entry");
    expect(body.items[0]).toMatchObject({
      path: "src/search.ts",
      line: 1,
    });
    expect(body.items[0].preview).toContain("search entry");
  });

  it("rejects an empty keyword instead of scanning the workspace", async () => {
    expect((await search("project-alpha", " ")).status).toBe(400);
  });

  it("rejects a row limit outside the bounded range", async () => {
    expect((await search("project-alpha", "needle", "&limit=500")).status).toBe(
      400,
    );
  });

  it("stops scanning when the caller aborts the request", async () => {
    const controller = new AbortController();
    controller.abort();
    const response = await workspaceSearchRoutes.request(
      `http://localhost/project-alpha/search/files?q=${encodeURIComponent("search entry")}`,
      { signal: controller.signal },
    );
    expect(response.status).toBe(200);
    
    expect((await response.json()).items).toEqual([]);
  });

  it("reports a project without a workspace as not found", async () => {
    const response = await search("project-missing", "needle");
    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({
      error: expect.stringMatching(/no registered workspace/i),
    });
  });
});
