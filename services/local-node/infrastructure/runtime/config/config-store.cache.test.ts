import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const isolation = vi.hoisted(() => ({ dataRoot: "" }));
vi.mock("../env.js", () => ({
  get DATA_ROOT() {
    return isolation.dataRoot;
  },
}));
vi.mock("../logger.js", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

type Store = typeof import("./config-store.js");
let store: Store;
let globalFile: string;
let templateFile: string;

beforeEach(async () => {
  isolation.dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), "synax-config-cache-"));
  vi.resetModules();
  store = await import("./config-store.js");
  globalFile = store.getGlobalConfigFilePath();
  templateFile = path.join(path.dirname(globalFile), "template-config.json");
});
afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(isolation.dataRoot, { recursive: true, force: true });
});

const readDisk = (file: string) => JSON.parse(fs.readFileSync(file, "utf8"));
const bumpMtime = (file: string) => {
  const later = new Date(Date.now() + 5_000);
  fs.utimesSync(file, later, later);
};

it("serves repeated reads from memory and still sees external edits", () => {
  store.getGlobalConfig();
  const read = vi.spyOn(fs, "readFileSync");
  store.getGlobalConfig();
  store.getGlobalConfig();
  expect(read.mock.calls.filter(([file]) => file === globalFile)).toHaveLength(0);

  const edited = { ...readDisk(globalFile), terminalShellPath: "/bin/zsh-external" };
  fs.writeFileSync(globalFile, JSON.stringify(edited, null, 2));
  bumpMtime(globalFile);
  expect(store.getGlobalConfig().terminalShellPath).toBe("/bin/zsh-external");
});

it("returns private copies so callers cannot pollute the cache", () => {
  const first = store.getGlobalConfig();
  first.providers.length = 0;
  (first as { terminalShellPath?: string }).terminalShellPath = "mutated";
  const second = store.getGlobalConfig();
  expect(second.providers.length).toBeGreaterThan(0);
  expect(second.terminalShellPath).not.toBe("mutated");
});

it("invalidates on every write path", () => {
  store.getGlobalConfig();
  store.updateGlobalConfig({ terminalShellPath: "/bin/bash-updated" }, "test");
  expect(store.getGlobalConfig().terminalShellPath).toBe("/bin/bash-updated");

  expect(store.getProjectConfig("p1")).toBeNull();
  store.upsertProjectConfig("p1", { modelId: "m1" }, "test");
  expect(store.getProjectConfig("p1")?.modelId).toBe("m1");
  store.upsertProjectConfig("p1", { modelId: "m2" }, "test");
  expect(store.getProjectConfig("p1")?.modelId).toBe("m2");
  expect(store.deleteProjectConfig("p1")).toBe(true);
  expect(store.getProjectConfig("p1")).toBeNull();
});

it("writes both global layers or neither", () => {
  const beforeTemplate = fs.readFileSync(templateFile, "utf8");
  const beforeGlobal = fs.readFileSync(globalFile, "utf8");
  const rename = fs.renameSync;
  let renames = 0;
  vi.spyOn(fs, "writeFileSync").mockImplementationOnce(() => {
    throw new Error("disk full");
  });
  vi.spyOn(fs, "renameSync").mockImplementation((from, to) => {
    renames++;
    return rename(from, to);
  });
  expect(() =>
    store.updateGlobalConfig({ terminalShellPath: "/bin/never" }, "test"),
  ).toThrow("disk full");
  expect(renames).toBe(0);
  expect(fs.readFileSync(templateFile, "utf8")).toBe(beforeTemplate);
  expect(fs.readFileSync(globalFile, "utf8")).toBe(beforeGlobal);
  expect(
    fs.readdirSync(path.dirname(globalFile)).filter((name) => name.endsWith(".tmp")),
  ).toEqual([]);
});
