import { lstat, mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { mkdtempSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { V2MigrationService } from "./service.js";
import { IMPORTED_MARKER } from "./plan.js";
import { migrationStatePath, writeStateFile } from "./state.js";
import type { MigrationStateFile } from "./contracts.js";

let roots: { base: string; v2: string; v3: string };

const SESSION = "runtime-sidecar/jsonl/sessions/ab/session-1";

async function write(relative: string, contents: string): Promise<string> {
  const target = path.join(roots.v2, relative);
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, contents, "utf8");
  return target;
}

async function exists(relative: string): Promise<boolean> {
  try {
    await stat(path.join(roots.v3, relative));
    return true;
  } catch {
    return false;
  }
}

function service(): V2MigrationService {
  return new V2MigrationService({
    dataRoot: roots.v3,
    v2Root: roots.v2,
    version: "0.16.8",
    persistIntervalMs: 0,
  });
}

async function run(migration: V2MigrationService) {
  await migration.start();
  return migration.waitForIdle();
}

beforeEach(async () => {
  const base = mkdtempSync(path.join(os.tmpdir(), "synax-v2-migration-"));
  roots = { base, v2: path.join(base, "v2"), v3: path.join(base, "v3") };
  await mkdir(roots.v2, { recursive: true });
  await mkdir(roots.v3, { recursive: true });
});

afterEach(async () => {
  await rm(roots.base, { recursive: true, force: true });
});

describe("v2 → v3 migration", () => {
  it("ignores the v2 root when the data root is not v3 (desktop-dev)", async () => {
    const dev = path.join(roots.base, "desktop-dev");
    await mkdir(dev, { recursive: true });
    await write("config/global-config.json", "{}");
    const migration = new V2MigrationService({ dataRoot: dev, version: "0.16.8" });
    expect((await migration.status()).state).toBe("not-needed");
  });

  it("reports nothing to do when the v2 root holds no user data", async () => {
    await mkdir(path.join(roots.v2, "logs"), { recursive: true });
    await writeFile(path.join(roots.v2, "readonly.lock"), "{}", "utf8");
    const migration = service();

    expect((await migration.status()).state).toBe("not-needed");
    expect((await run(migration)).state).toBe("not-needed");
    expect(await exists("config")).toBe(false);
  });

  it("copies user data and leaves sessions to the sidecar converter", async () => {
    await write("config/global-config.json", '{"providers":[]}');
    await write("projects.json", '{"items":[{"id":"ws_v2"}]}');
    await write("device/preferences.json", '{"token":"t"}');
    await write(`${SESSION}/log.000000`, "frames");
    await write(`${SESSION}/history/history.000000`, "history");
    await write(`${SESSION}/LOCK`, "held");
    await write("runtime-sidecar/metrics/counts.json", "{}");
    await write("logs/api-2026-11-16.log", "log line");
    await write("cache/render.json", "{}");
    await write("worktrees/project/wt", "linked");

    const migration = service();
    const snapshot = await run(migration);

    expect(snapshot.state).toBe("done");
    expect(snapshot.error).toBeNull();
    const carriedConfig = JSON.parse(
      await readFile(path.join(roots.v3, "config/global-config.json"), "utf8"),
    ) as { providers: unknown[] };
    expect(carriedConfig.providers).toEqual([]);
    
    const registry = JSON.parse(
      await readFile(path.join(roots.v3, "projects.json"), "utf8"),
    ) as { items: Array<{ id: string }> };
    expect(registry.items.map((item) => item.id)).toEqual(["ws_v2"]);
    expect(await exists("device/preferences.json")).toBe(true);
    
    expect(await exists(SESSION)).toBe(false);
    expect(await exists(`${SESSION}/history/history.000000`)).toBe(false);
    
    expect(await exists(`${SESSION}/LOCK`)).toBe(false);
    expect(await exists("runtime-sidecar/metrics/counts.json")).toBe(false);
    expect(await exists("logs/api-2026-11-16.log")).toBe(false);
    expect(await exists("cache/render.json")).toBe(false);
    
    expect((await lstat(path.join(roots.v3, "worktrees"))).isSymbolicLink()).toBe(true);
    
    expect(await readFile(path.join(roots.v2, "config/global-config.json"), "utf8")).toBe(
      '{"providers":[]}',
    );
    expect(snapshot.entries.total).toBeGreaterThan(0);
    expect(snapshot.bytes.copied).toBe(snapshot.bytes.total);
  });

  it("does not report rebuildable v2 leftovers as unverified", async () => {
    
    await write(`${SESSION}/log.000000`, "frames");
    await write(`${SESSION}/runtime-checkpoint.bin`, "ckpt");
    await write(`${SESSION}/runtime-checkpoint.bak`, "previous generation");
    await write(`${SESSION}/.DS_Store`, "finder");
    await mkdir(path.join(roots.v3, SESSION), { recursive: true });
    await writeFile(path.join(roots.v3, SESSION, "log.000000"), "frames", "utf8");
    await writeFile(path.join(roots.v3, SESSION, "runtime-checkpoint.bin"), "ckpt", "utf8");
    await writeFile(path.join(roots.v3, "upgraded-to-v3.json"), "{}", "utf8");

    const snapshot = await run(service());

    expect(snapshot.error).toBeNull();
    expect(snapshot.state).toBe("done");
    expect(await exists(`${SESSION}/runtime-checkpoint.bak`)).toBe(false);
    expect(await exists(`${SESSION}/.DS_Store`)).toBe(false);
  });

  it("never overwrites data v3 already has, so newer work survives the migration", async () => {
    await write("config/global-config.json", '{"providers":["v2"]}');
    await write("projects.json", '{"items":[{"id":"ws_v2"}]}');
    await mkdir(path.join(roots.v3, "config"), { recursive: true });
    await writeFile(
      path.join(roots.v3, "projects.json"),
      '{"items":[{"id":"ws_v3"}]}',
      "utf8",
    );
    await writeFile(
      path.join(roots.v3, "config/global-config.json"),
      '{"providers":["v3-newer"]}',
      "utf8",
    );
    
    await writeFile(path.join(roots.v3, "upgraded-to-v3.json"), "{}", "utf8");

    const snapshot = await run(service());

    expect(snapshot.state).toBe("done");
    
    const config = JSON.parse(
      await readFile(path.join(roots.v3, "config/global-config.json"), "utf8"),
    ) as { providers: unknown[] };
    expect(config.providers).toEqual(["v3-newer"]);
    
    const registry = JSON.parse(
      await readFile(path.join(roots.v3, "projects.json"), "utf8"),
    ) as { items: Array<{ id: string }> };
    expect(registry.items.map((item) => item.id).sort()).toEqual(["ws_v2", "ws_v3"]);
  });

  it("lets the v2 configuration win on a first v3 launch, where v3 only holds defaults", async () => {
    await write("config/global-config.json", '{"providers":["v2"]}');
    
    await mkdir(path.join(roots.v3, "config"), { recursive: true });
    await writeFile(
      path.join(roots.v3, "config/global-config.json"),
      '{"providers":[]}',
      "utf8",
    );

    const snapshot = await run(service());

    expect(snapshot.state).toBe("done");
    expect(snapshot.fresh).toBe(true);
    const config = JSON.parse(
      await readFile(path.join(roots.v3, "config/global-config.json"), "utf8"),
    ) as { providers: unknown[] };
    expect(config.providers).toEqual(["v2"]);
  });

  it("keeps the first-launch decision when the user quits before the wizard starts", async () => {
    await write("config/global-config.json", '{"providers":["v2"]}');
    await mkdir(path.join(roots.v3, "config"), { recursive: true });
    await writeFile(
      path.join(roots.v3, "config/global-config.json"),
      '{"providers":[]}',
      "utf8",
    );

    const first = service();
    const pending = await first.status();
    expect(pending.state).toBe("pending");
    expect(pending.fresh).toBe(true);
    await writeFile(path.join(roots.v3, "upgraded-to-v3.json"), "{}", "utf8");

    const snapshot = await run(service());
    expect(snapshot.state).toBe("done");
    const config = JSON.parse(
      await readFile(path.join(roots.v3, "config/global-config.json"), "utf8"),
    ) as { providers: unknown[] };
    expect(config.providers).toEqual(["v2"]);
  });

  it("is idempotent: a second run copies nothing and keeps the done state", async () => {
    await write("config/global-config.json", '{"providers":[]}');
    await write(`${SESSION}/log.000000`, "frames");

    const first = await run(service());
    expect(first.state).toBe("done");

    const second = service();
    const status = await second.status();
    expect(status.state).toBe("done");
    expect((await run(second)).state).toBe("done");
  });

  it("resumes an interrupted run instead of copying everything again", async () => {
    await write("config/global-config.json", '{"providers":[]}');
    await write(`${SESSION}/log.000000`, "frames");
    
    await mkdir(path.join(roots.v3, "config"), { recursive: true });
    await writeFile(path.join(roots.v3, "config/global-config.json"), '{"providers":[]}', "utf8");
    const interrupted: MigrationStateFile = {
      state: "running",
      stage: "copy",
      version: "0.16.8",
      from: roots.v2,
      to: roots.v3,
      pid: 1,
      startedAt: new Date(0).toISOString(),
      finishedAt: null,
      error: null,
      bytes: { total: 0, copied: 0 },
      files: { total: 0, copied: 0 },
      entries: { total: 0, copied: 0, skipped: 0, failed: 0 },
    };
    await writeStateFile(roots.v3, interrupted);

    const migration = service();
    const pending = await migration.status();
    expect(pending.state).toBe("pending");
    expect(pending.resumed).toBe(true);

    const snapshot = await run(migration);
    expect(snapshot.state).toBe("done");
    expect(snapshot.resumed).toBe(true);
    
    expect(await exists(SESSION)).toBe(false);
  });

  it("fails loudly when a file cannot be copied, and finishes after a retry", async () => {
    const device = await write("device/preferences.json", '{"token":"t"}');
    await write("config/global-config.json", '{"providers":[]}');
    const { chmod } = await import("node:fs/promises");
    await chmod(device, 0o000);

    const migration = service();
    const failed = await run(migration);
    expect(failed.state).toBe("failed");
    expect(failed.error).toContain("incomplete");
    expect(await exists("device/preferences.json")).toBe(false);

    await chmod(device, 0o644);
    const retried = await run(service());
    expect(retried.state).toBe("done");
    expect(await exists("device/preferences.json")).toBe(true);
  });

  it("keeps the state file as the single source of truth for the next launch", async () => {
    await write("config/global-config.json", '{"providers":[]}');
    await run(service());
    const stored = JSON.parse(await readFile(migrationStatePath(roots.v3), "utf8")) as MigrationStateFile;
    expect(stored.state).toBe("done");
    expect(stored.from).toBe(roots.v2);
    expect(stored.to).toBe(roots.v3);
    expect(stored.version).toBe("0.16.8");
  });
});
