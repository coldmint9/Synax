import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it } from "vitest";
import {
  SHARED_ENV_DIRS,
  V3_SKELETON_DIRS,
  SYNAX_HOME_DIRNAME,
  assertInsideV3,
  bootstrapDataRoot,
  resolveDataRoot,
  resolveMigrationSourceRoot,
  resolveV2Root,
} from "./data-root.js";

let scratch: string | undefined;
function makeScratch(): string {
  scratch = fs.mkdtempSync(path.join(os.tmpdir(), "synax-data-root-"));
  return scratch;
}
afterEach(() => {
  if (scratch) fs.rmSync(scratch, { recursive: true, force: true });
  scratch = undefined;
});
const tmpLeftovers = (dir: string) =>
  fs.readdirSync(dir).filter((name) => name.includes(".tmp-"));

it("defaults the data root to the v3 sibling of the frozen v2 root", () => {
  expect(resolveDataRoot({})).toBe(
    path.join(os.homedir(), SYNAX_HOME_DIRNAME, "v3"),
  );
  expect(resolveDataRoot({ DATA_ROOT: "/custom/root" })).toBe("/custom/root");
  expect(
    resolveDataRoot({ DATA_ROOT: "relative-root", SYNAX_V2_ROOT: "/ignored" }),
  ).toBe(path.resolve("relative-root"));
});

it("keeps test processes in temp space instead of the home directory", () => {
  const fromTestEnv = resolveDataRoot({ NODE_ENV: "test" });
  expect(fromTestEnv.startsWith(os.tmpdir())).toBe(true);
  expect(fromTestEnv).not.toContain(SYNAX_HOME_DIRNAME);
  
  expect(resolveDataRoot().startsWith(os.tmpdir())).toBe(true);
});

it("places the read-only root next to the data root, overridable by SYNAX_V2_ROOT", () => {
  expect(resolveV2Root(path.join(path.sep, "home", "u", ".synax", "v3"), {})).toBe(
    path.join(path.sep, "home", "u", ".synax", "v2"),
  );
  expect(resolveV2Root("/data/v3", { SYNAX_V2_ROOT: "/mnt/v2" })).toBe("/mnt/v2");
});

it("offers a migration source only beside a v3 root", () => {
  expect(resolveMigrationSourceRoot("/home/u/.synax/v3", {})).toBe("/home/u/.synax/v2");
  
  expect(resolveMigrationSourceRoot("/home/u/.synax/desktop-dev", {})).toBeNull();
  expect(
    resolveMigrationSourceRoot("/data/desktop-dev", { SYNAX_V2_ROOT: "/mnt/v2" }),
  ).toBe("/mnt/v2");
});

it("creates the v3 skeleton, shared links, the v2 lock and the upgrade marker", async () => {
  const base = makeScratch();
  const dataRoot = path.join(base, "v3");
  const v2Root = path.join(base, "v2");
  const result = await bootstrapDataRoot({ dataRoot, v2Root, pid: 4321, version: "9.9.9" });

  expect(result).toMatchObject({ dataRoot, v2Root, warnings: [] });
  for (const dir of V3_SKELETON_DIRS) {
    expect(fs.statSync(path.join(dataRoot, dir)).isDirectory()).toBe(true);
  }
  for (const name of SHARED_ENV_DIRS) {
    const link = path.join(dataRoot, name);
    expect(fs.lstatSync(link).isSymbolicLink()).toBe(true);
    expect(fs.readlinkSync(link)).toBe(path.join(v2Root, name));
    expect(fs.statSync(link).isDirectory()).toBe(true);
  }
  const lock = JSON.parse(fs.readFileSync(path.join(v2Root, "readonly.lock"), "utf8"));
  expect(lock).toMatchObject({ pid: 4321, version: "9.9.9", root: dataRoot });
  expect(Number.isNaN(Date.parse(lock.at))).toBe(false);
  const marker = JSON.parse(fs.readFileSync(path.join(dataRoot, "upgraded-to-v3.json"), "utf8"));
  expect(marker).toMatchObject({ version: "9.9.9" });
  expect(Number.isNaN(Date.parse(marker.at))).toBe(false);

  
  expect(tmpLeftovers(v2Root)).toEqual([]);
  expect(tmpLeftovers(dataRoot)).toEqual([]);
  expect(fs.readdirSync(v2Root).sort()).toEqual(["agent-home", "readonly.lock", "worktrees"]);
  expect(fs.readdirSync(base).sort()).toEqual(["v2", "v3"]);
});

it("is idempotent: a second bootstrap creates nothing and links each directory once", async () => {
  const base = makeScratch();
  const dataRoot = path.join(base, "v3");
  const v2Root = path.join(base, "v2");
  await bootstrapDataRoot({ dataRoot, v2Root, pid: 1, version: "1.0.0" });
  const markerBefore = fs.readFileSync(path.join(dataRoot, "upgraded-to-v3.json"), "utf8");

  const second = await bootstrapDataRoot({ dataRoot, v2Root, pid: 2, version: "1.0.0" });

  expect(second.created).toEqual([]);
  expect(second.warnings).toEqual([]);
  expect(fs.readFileSync(path.join(dataRoot, "upgraded-to-v3.json"), "utf8")).toBe(markerBefore);
  
  const lock = JSON.parse(fs.readFileSync(path.join(v2Root, "readonly.lock"), "utf8"));
  expect(lock).toMatchObject({ pid: 2, root: dataRoot });
  for (const name of SHARED_ENV_DIRS) {
    expect(fs.lstatSync(path.join(dataRoot, name)).isSymbolicLink()).toBe(true);
  }
});

it("never replaces an existing real directory in v3 with a link", async () => {
  const base = makeScratch();
  const dataRoot = path.join(base, "v3");
  const kept = path.join(dataRoot, "agent-home");
  fs.mkdirSync(kept, { recursive: true });
  fs.writeFileSync(path.join(kept, "keep.txt"), "local");

  const result = await bootstrapDataRoot({ dataRoot, v2Root: path.join(base, "v2") });

  expect(fs.lstatSync(kept).isSymbolicLink()).toBe(false);
  expect(fs.readFileSync(path.join(kept, "keep.txt"), "utf8")).toBe("local");
  expect(result.warnings.join(" ")).toContain(kept);
  
  expect(fs.lstatSync(path.join(dataRoot, "worktrees")).isSymbolicLink()).toBe(true);
});

it("refuses to write outside the v3 data root", () => {
  const dataRoot = path.join(path.sep, "data", "v3");
  expect(assertInsideV3(dataRoot, dataRoot)).toBe(dataRoot);
  expect(assertInsideV3(dataRoot, path.join(dataRoot, "logs", "a.jsonl"))).toBe(
    path.join(dataRoot, "logs", "a.jsonl"),
  );
  expect(() => assertInsideV3(dataRoot, path.join(dataRoot, "..", "v2", "x"))).toThrow(
    /outside the v3 data root/,
  );
  expect(() => assertInsideV3(dataRoot, path.join(dataRoot, "..", "v30", "x"))).toThrow(
    /outside the v3 data root/,
  );
});
