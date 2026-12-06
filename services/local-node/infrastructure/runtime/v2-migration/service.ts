









import fs from "node:fs/promises";
import path from "node:path";
import {
  UPGRADED_MARKER_NAME,
  bootstrapDataRoot,
  resolveMigrationSourceRoot,
} from "../data-root.js";
import { logger } from "../logger.js";
import type { MigrationSnapshot, MigrationStateFile } from "./contracts.js";
import { copyUnit, verifyUnit } from "./copier.js";
import { carryConfigState } from "./config-state.js";
import { hasMigratableData, scanV2, type MigrationUnit } from "./plan.js";
import { carryWorkspaceState } from "./workspace-state.js";
import {
  emptySnapshot,
  readStateFile,
  snapshotFromFile,
  writeStateFile,
} from "./state.js";

export interface V2MigrationOptions {
  dataRoot: string;
  
  v2Root?: string;
  version?: string | null;
  
  prepare?: () => Promise<void>;
  
  persistIntervalMs?: number;
}

type Listener = (snapshot: MigrationSnapshot) => void;

export class V2MigrationService {
  private readonly dataRoot: string;
  
  private readonly sourceRoot: string | null;
  private readonly version: string | null;
  private readonly prepare: () => Promise<void>;
  private readonly persistIntervalMs: number;
  private readonly listeners = new Set<Listener>();
  private snapshot: MigrationSnapshot;
  private running: Promise<void> | null = null;
  private lastPersistAt = 0;
  
  private fresh: boolean | null = null;

  constructor(options: V2MigrationOptions) {
    this.dataRoot = path.resolve(options.dataRoot);
    this.sourceRoot = options.v2Root
      ? path.resolve(options.v2Root)
      : resolveMigrationSourceRoot(this.dataRoot);
    this.version = options.version ?? null;
    this.persistIntervalMs = options.persistIntervalMs ?? 1_000;
    this.prepare =
      options.prepare ??
      (async () => {
        await bootstrapDataRoot({
          dataRoot: this.dataRoot,
          ...(this.sourceRoot ? { v2Root: this.sourceRoot } : {}),
          version: this.version ?? undefined,
        });
      });
    this.snapshot = emptySnapshot(this.sourceRoot ?? "", this.dataRoot, this.version);
  }

  get roots(): { from: string; to: string } {
    return { from: this.sourceRoot ?? "", to: this.dataRoot };
  }

  
  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  



  async status(): Promise<MigrationSnapshot> {
    if (this.running) return { ...this.snapshot };
    const file = await readStateFile(this.dataRoot);
    if (!file) {
      const fresh = await this.isFreshRoot();
      const needed = this.sourceRoot ? await hasMigratableData(this.sourceRoot) : false;
      if (needed) {
        
        await this.memoizeFreshness(fresh);
      }
      return {
        ...emptySnapshot(this.sourceRoot ?? "", this.dataRoot, this.version, fresh),
        state: needed ? "pending" : "not-needed",
      };
    }
    if (file.state === "running") {
      return { ...snapshotFromFile(file, this.version), state: "pending", resumed: true };
    }
    return snapshotFromFile(file, this.version);
  }

  


  async start(): Promise<MigrationSnapshot> {
    if (this.running) return { ...this.snapshot };
    const current = await this.status();
    if (current.state === "not-needed" || current.state === "done") {
      this.snapshot = current;
      return { ...this.snapshot };
    }
    this.snapshot = {
      ...current,
      fresh: current.fresh,
      state: "running",
      stage: "scan",
      current: null,
      error: null,
      startedAt: new Date().toISOString(),
      finishedAt: null,
    };
    await this.persist(true);
    this.publish();
    this.running = this.run(current.resumed).finally(() => {
      this.running = null;
    });
    return { ...this.snapshot };
  }

  
  async waitForIdle(): Promise<MigrationSnapshot> {
    await this.running;
    return { ...this.snapshot };
  }

  



  private async isFreshRoot(): Promise<boolean> {
    if (this.fresh === null) {
      this.fresh = !(await fs
        .stat(path.join(this.dataRoot, UPGRADED_MARKER_NAME))
        .then(() => true)
        .catch(() => false));
    }
    return this.fresh;
  }

  
  private async memoizeFreshness(fresh: boolean): Promise<void> {
    const existing = await readStateFile(this.dataRoot);
    if (existing) return;
    await writeStateFile(this.dataRoot, {
      state: "pending",
      stage: "idle",
      version: this.version,
      from: this.sourceRoot ?? "",
      to: this.dataRoot,
      pid: process.pid,
      startedAt: null,
      finishedAt: null,
      error: null,
      bytes: { total: 0, copied: 0 },
      files: { total: 0, copied: 0 },
      entries: { total: 0, copied: 0, skipped: 0, failed: 0 },
      fresh,
    }).catch((error) => {
      logger.warn({ error }, "v2 migration freshness could not be recorded");
    });
  }

  private publish(): void {
    const snapshot = { ...this.snapshot };
    for (const listener of this.listeners) {
      try {
        listener(snapshot);
      } catch (error) {
        logger.warn({ error }, "v2 migration listener failed");
      }
    }
  }

  private async persist(force = false): Promise<void> {
    const now = Date.now();
    if (!force && now - this.lastPersistAt < this.persistIntervalMs) return;
    this.lastPersistAt = now;
    const state: MigrationStateFile = {
      state: this.snapshot.state === "not-needed" ? "pending" : this.snapshot.state,
      stage: this.snapshot.stage,
      version: this.snapshot.version,
      from: this.snapshot.from,
      to: this.snapshot.to,
      pid: process.pid,
      startedAt: this.snapshot.startedAt,
      finishedAt: this.snapshot.finishedAt,
      error: this.snapshot.error,
      bytes: this.snapshot.bytes,
      files: this.snapshot.files,
      entries: this.snapshot.entries,
      fresh: this.snapshot.fresh,
    };
    await writeStateFile(this.dataRoot, state).catch((error) => {
      logger.warn({ error }, "v2 migration state could not be written");
    });
  }

  private setStage(stage: MigrationSnapshot["stage"]): void {
    this.snapshot = { ...this.snapshot, stage };
    this.publish();
  }

  private fail(message: string): void {
    this.snapshot = {
      ...this.snapshot,
      state: "failed",
      stage: "idle",
      current: null,
      error: message,
      finishedAt: new Date().toISOString(),
    };
    this.publish();
  }

  private async run(resumed: boolean): Promise<void> {
    const from = this.sourceRoot;
    const { to } = this.roots;
    
    const fresh = this.snapshot.fresh;
    if (!from) {
      this.fail("no v2 source root is configured for this data root");
      return;
    }
    try {
      logger.info(
        { event: "storage.v2_migration_start", from, to, resumed },
        "Migrating v2 data into v3",
      );
      const scan = await scanV2(from);
      this.snapshot = {
        ...this.snapshot,
        resumed,
        entries: { total: scan.units.length, copied: 0, skipped: 0, failed: 0 },
        files: { total: scan.files, copied: 0 },
        bytes: { total: scan.bytes, copied: 0 },
      };
      this.publish();
      await this.persist(true);

      this.setStage("prepare");
      await this.guardFreeSpace(scan.bytes);
      await this.prepare();

      this.setStage("copy");
      const failedUnits: string[] = [];
      for (const unit of scan.units) {
        this.snapshot = { ...this.snapshot, current: unit.relative };
        try {
          const outcome = await copyUnit(unit, { from, to }, { replaceExisting: fresh });
          this.snapshot = {
            ...this.snapshot,
            entries: {
              ...this.snapshot.entries,
              copied: this.snapshot.entries.copied + 1,
              skipped: this.snapshot.entries.skipped + (outcome.skipped ? 1 : 0),
            },
            files: {
              ...this.snapshot.files,
              copied: Math.min(
                this.snapshot.files.total,
                this.snapshot.files.copied +
                  (unit.kind === "session" ? unit.files : 1),
              ),
            },
            bytes: {
              ...this.snapshot.bytes,
              copied: Math.min(
                this.snapshot.bytes.total,
                this.snapshot.bytes.copied + outcome.present,
              ),
            },
          };
        } catch (error) {
          failedUnits.push(unit.relative);
          this.snapshot = {
            ...this.snapshot,
            entries: {
              ...this.snapshot.entries,
              copied: this.snapshot.entries.copied + 1,
              failed: this.snapshot.entries.failed + 1,
            },
          };
          logger.warn(
            { event: "storage.v2_migration_unit_failed", unit: unit.relative, error },
            "v2 migration unit failed",
          );
        }
        await this.persist();
        this.publish();
      }

      
      const workspaces = await carryWorkspaceState({ from, to });
      if (workspaces.warnings.length > 0) {
        logger.warn(
          { event: "storage.v2_migration_workspaces_incomplete", warnings: workspaces.warnings },
          "Some workspace state could not be carried into v3",
        );
      }

      
      const config = await carryConfigState({ from, to }, { replaceExisting: fresh });
      if (config.warnings.length > 0) {
        logger.warn(
          { event: "storage.v2_migration_config_incomplete", warnings: config.warnings },
          "Some configuration could not be carried into v3",
        );
      }

      this.setStage("verify");
      const mismatches: string[] = [];
      let conflicts = 0;
      for (const unit of scan.units) {
        if (failedUnits.includes(unit.relative)) continue;
        const verified = await verifyUnit(unit, { from, to }, { strict: fresh });
        mismatches.push(...verified.mismatches);
        conflicts += verified.conflicts;
      }
      if (conflicts > 0) {
        
        logger.info(
          { event: "storage.v2_migration_conflicts", conflicts },
          "v3 already held different data for some v2 paths",
        );
      }
      if (failedUnits.length > 0 || mismatches.length > 0) {
        this.fail(
          `v2 migration incomplete: ${failedUnits.length} failed, ${mismatches.length} unverified` +
            (mismatches.length > 0 ? ` (${mismatches.slice(0, 3).join(", ")})` : ""),
        );
        await this.persist(true);
        return;
      }

      this.setStage("done");
      this.snapshot = {
        ...this.snapshot,
        state: "done",
        stage: "done",
        current: null,
        files: { ...this.snapshot.files, copied: this.snapshot.files.total },
        bytes: { ...this.snapshot.bytes, copied: this.snapshot.bytes.total },
        finishedAt: new Date().toISOString(),
      };
      await this.persist(true);
      this.publish();
      logger.info(
        {
          event: "storage.v2_migration_done",
          entries: this.snapshot.entries,
          bytes: this.snapshot.bytes.total,
        },
        "v2 data is available in v3",
      );
    } catch (error) {
      this.fail(error instanceof Error ? error.message : String(error));
      await this.persist(true);
      logger.error(
        { event: "storage.v2_migration_failed", error },
        "v2 migration failed",
      );
    }
  }

  



  private async guardFreeSpace(needed: number): Promise<void> {
    if (needed <= 0) return;
    try {
      const stats = await fs.statfs(this.dataRoot);
      const available = Number(stats.bavail) * Number(stats.bsize);
      if (available > 0 && available < needed) {
        throw new Error(
          `v2 migration needs ${Math.ceil(needed / 1024 / 1024)} MB but only ` +
            `${Math.floor(available / 1024 / 1024)} MB is free at ${this.dataRoot}`,
        );
      }
    } catch (error) {
      if (error instanceof Error && error.message.startsWith("v2 migration needs")) {
        throw error;
      }
      
    }
  }
}


export type { MigrationUnit };
