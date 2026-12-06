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

import type { SuperCodingConfig } from "../../../../../packages/contracts/super-coding.js";
import type { ProviderDef } from "./config-types.js";

type Store = typeof import("./config-store.js");
let store: Store;
let globalFile: string;

beforeEach(async () => {
  isolation.dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), "synax-config-super-"));
  vi.resetModules();
  store = await import("./config-store.js");
  globalFile = store.getGlobalConfigFilePath();
});
afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(isolation.dataRoot, { recursive: true, force: true });
});

function provider(id: string, models: string[]): ProviderDef {
  return {
    id,
    label: id,
    status: "live",
    kind: "api",
    caps: { canFollowUp: true, canCancel: true },
    models: models.map((model) => ({ id: model, label: model })),
  };
}

const poolModel = (id: string) => ({ id, label: id, enabled: true, tags: [] });


const stalePool: SuperCodingConfig = {
  models: [poolModel("custom-api:gone/opus")],
  routes: [{ taskTypes: ["implement"], model: "custom-api:gone/opus" }],
  defaultModel: "custom-api:gone/opus",
  maxNodes: 8,
  maxConcurrent: 5,
};

function writeGlobal(patch: Record<string, unknown>): void {
  const current = JSON.parse(fs.readFileSync(globalFile, "utf8"));
  fs.writeFileSync(globalFile, JSON.stringify({ ...current, ...patch }, null, 2));
  const later = new Date(Date.now() + 5_000);
  fs.utimesSync(globalFile, later, later);
}

it("never exposes stored pool references whose provider was deleted", () => {
  writeGlobal({
    providers: [provider("custom-api:live", ["deepseek-flash"])],
    superCoding: stalePool,
  });

  const config = store.getGlobalConfig();
  expect(config.superCoding?.models).toEqual([]);
  expect(config.superCoding?.routes).toEqual([]);
  expect(config.superCoding?.defaultModel).toBe("");
});

it("prunes a superCoding patch before it is persisted", () => {
  const next = store.updateGlobalConfig({ superCoding: stalePool }, "test");

  expect(next.superCoding?.routes).toEqual([]);
  expect(next.superCoding?.defaultModel).toBe("");
  expect(JSON.parse(fs.readFileSync(globalFile, "utf8")).superCoding.routes).toEqual(
    [],
  );
});

it("prunes the stored pool when the provider list drops a provider", () => {
  writeGlobal({
    providers: [provider("custom-api:gone", ["opus"])],
    superCoding: stalePool,
  });

  const next = store.updateGlobalConfig(
    { providers: [provider("custom-api:live", ["deepseek-flash"])] },
    "test",
  );

  expect(next.superCoding?.models).toEqual([]);
  expect(next.superCoding?.routes).toEqual([]);
  expect(next.superCoding?.defaultModel).toBe("");
  const stored = JSON.parse(fs.readFileSync(globalFile, "utf8")).superCoding;
  expect(stored.models).toEqual([]);
  expect(stored.routes).toEqual([]);
  expect(stored.defaultModel).toBe("");
});
