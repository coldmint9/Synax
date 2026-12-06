import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { carryWorkspaceState } from "./workspace-state.js";
import { isWorkspaceState } from "./workspace-state-paths.js";

let base: string;
let roots: { from: string; to: string };

beforeEach(async () => {
  base = await mkdtemp(path.join(os.tmpdir(), "synax-workspace-carry-"));
  roots = { from: path.join(base, "v2"), to: path.join(base, "v3") };
  await mkdir(roots.from, { recursive: true });
  await mkdir(roots.to, { recursive: true });
});

afterEach(async () => {
  await rm(base, { recursive: true, force: true });
});

async function registry(relative: "from" | "to"): Promise<{ items: Array<{ id: string }> }> {
  return JSON.parse(
    await readFile(path.join(roots[relative], "projects.json"), "utf8"),
  ) as { items: Array<{ id: string }> };
}

it("only treats the root registry and per-workspace settings as workspace state", () => {
  expect(isWorkspaceState("projects.json")).toBe(true);
  expect(isWorkspaceState("project-settings/ws_a.json")).toBe(true);
  
  expect(isWorkspaceState("runtime-sidecar/jsonl/sessions/ab/session-1/projects.json")).toBe(
    false,
  );
  expect(isWorkspaceState("project-settings/nested/ws_a.json")).toBe(false);
});

it("carries the v2 workspaces into an empty v3 registry", async () => {
  await writeFile(
    path.join(roots.from, "projects.json"),
    JSON.stringify({ items: [{ id: "ws_v2", name: "Old" }] }),
    "utf8",
  );

  const carry = await carryWorkspaceState(roots);

  expect(carry.added).toEqual(["ws_v2"]);
  expect((await registry("to")).items).toEqual([{ id: "ws_v2", name: "Old" }]);
});

it("keeps every v3 workspace and only appends the missing v2 ones", async () => {
  await writeFile(
    path.join(roots.from, "projects.json"),
    JSON.stringify({ items: [{ id: "ws_shared" }, { id: "ws_v2" }] }),
    "utf8",
  );
  await writeFile(
    path.join(roots.to, "projects.json"),
    JSON.stringify({ items: [{ id: "ws_shared", name: "v3 wins" }, { id: "ws_v3" }] }),
    "utf8",
  );

  const carry = await carryWorkspaceState(roots);
  const items = (await registry("to")).items;

  expect(items.map((item) => item.id)).toEqual(["ws_shared", "ws_v3", "ws_v2"]);
  
  expect(items.find((item) => item.id === "ws_shared")).toMatchObject({ name: "v3 wins" });
  expect(carry.added).toEqual(["ws_v2"]);
  expect(carry.kept).toEqual(["ws_shared", "ws_v3"]);
});

it("fills missing workspace settings without touching the ones v3 already has", async () => {
  await writeFile(
    path.join(roots.from, "projects.json"),
    JSON.stringify({ items: [{ id: "ws_a" }, { id: "ws_b" }] }),
    "utf8",
  );
  await mkdir(path.join(roots.from, "project-settings"), { recursive: true });
  await writeFile(path.join(roots.from, "project-settings", "ws_a.json"), '{"v2":true}', "utf8");
  await writeFile(path.join(roots.from, "project-settings", "ws_b.json"), '{"v2":true}', "utf8");
  await mkdir(path.join(roots.to, "project-settings"), { recursive: true });
  await writeFile(path.join(roots.to, "project-settings", "ws_a.json"), '{"v3":true}', "utf8");

  const carry = await carryWorkspaceState(roots);

  expect(carry.settings).toEqual(["project-settings/ws_b.json"]);
  expect(
    await readFile(path.join(roots.to, "project-settings", "ws_a.json"), "utf8"),
  ).toBe('{"v3":true}');
  expect(
    await readFile(path.join(roots.to, "project-settings", "ws_b.json"), "utf8"),
  ).toBe('{"v2":true}');
});

it("reports an unreadable v2 registry instead of throwing away the v3 one", async () => {
  await writeFile(path.join(roots.from, "projects.json"), "{not json", "utf8");
  await writeFile(
    path.join(roots.to, "projects.json"),
    JSON.stringify({ items: [{ id: "ws_v3" }] }),
    "utf8",
  );

  const carry = await carryWorkspaceState(roots);

  expect(carry.added).toEqual([]);
  expect(carry.warnings.join(" ")).toContain("unreadable");
  expect((await registry("to")).items.map((item) => item.id)).toEqual(["ws_v3"]);
});

it("adds nothing when the v2 root has no registry", async () => {
  const carry = await carryWorkspaceState(roots);
  expect(carry.added).toEqual([]);
  expect(carry.settings).toEqual([]);
  await expect(readFile(path.join(roots.to, "projects.json"), "utf8")).rejects.toThrow();
});
