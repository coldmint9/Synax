import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { DATA_ROOT } from "../runtime/env.js";
import { logger } from "../runtime/logger.js";

export type RetiredSessionReason = "archived" | "deleted";








export interface RetiredSessionEntry {
  sessionId: string;
  projectId: string;
  title: string;
  sessionGroup: string | null;
  parentSessionId: string | null;
  status: string;
  createdAt: string;
  completedAt: string | null;
  updatedAt: string;
  retiredAt: string;
  retiredReason: RetiredSessionReason;
  
  analytics: unknown | null;
  
  contextUsage: unknown | null;
}

interface LedgerFile {
  version: 1;
  projectId: string;
  sessions: RetiredSessionEntry[];
}

const LEDGER_VERSION = 1;

function isString(value: unknown): value is string {
  return typeof value === "string";
}

function isEntry(value: unknown): value is RetiredSessionEntry {
  if (!value || typeof value !== "object") return false;
  const entry = value as Record<string, unknown>;
  return (
    isString(entry.sessionId) &&
    isString(entry.projectId) &&
    isString(entry.status) &&
    isString(entry.createdAt) &&
    isString(entry.updatedAt) &&
    isString(entry.retiredAt) &&
    (entry.retiredReason === "archived" || entry.retiredReason === "deleted")
  );
}







export class RetainedAnalyticsStore {
  private readonly pending = new Map<string, Promise<void>>();

  constructor(
    readonly directory = path.join(DATA_ROOT, "analytics", "retired-sessions"),
  ) {}

  private filename(projectId: string): string {
    return path.join(
      this.directory,
      `${createHash("sha256").update(projectId).digest("hex")}.json`,
    );
  }

  

  async read(projectId: string): Promise<RetiredSessionEntry[]> {
    if (!projectId) return [];
    return (await this.readLedger(this.filename(projectId)))?.sessions ?? [];
  }

  async readAll(): Promise<Map<string, RetiredSessionEntry[]>> {
    const ledgers = new Map<string, RetiredSessionEntry[]>();
    let files: string[];
    try {
      files = await fs.readdir(this.directory);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT")
        logger.warn({ error }, "[analytics] retired-session directory is unreadable");
      return ledgers;
    }
    for (const file of files) {
      if (!/^[a-f0-9]{64}\.json$/.test(file)) continue;
      const ledger = await this.readLedger(path.join(this.directory, file));
      if (ledger?.sessions.length) ledgers.set(ledger.projectId, ledger.sessions);
    }
    return ledgers;
  }

  private async readLedger(filename: string): Promise<LedgerFile | null> {
    let raw: string;
    try {
      raw = await fs.readFile(filename, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT")
        logger.warn(
          { error, filename },
          "[analytics] retired-session ledger is unreadable",
        );
      return null;
    }
    try {
      const parsed = JSON.parse(raw) as Partial<LedgerFile>;
      const projectId = parsed?.projectId;
      if (!projectId || typeof projectId !== "string" || filename !== this.filename(projectId) || !Array.isArray(parsed.sessions)) {
        logger.warn(
          { projectId },
          "[analytics] retired-session ledger does not belong to its project",
        );
        return null;
      }
      return { version: LEDGER_VERSION, projectId, sessions: parsed.sessions.filter((entry) => isEntry(entry) && entry.projectId === projectId) };
    } catch (error) {
      logger.warn(
        { error, filename },
        "[analytics] retired-session ledger is corrupt",
      );
      return null;
    }
  }

  






  async upsert(
    projectId: string,
    entries: readonly RetiredSessionEntry[],
  ): Promise<void> {
    if (!projectId || entries.length === 0) return;
    await this.enqueue(projectId, async () => {
      const merged = new Map(
        (await this.read(projectId)).map(
          (entry) => [entry.sessionId, entry] as const,
        ),
      );
      for (const entry of entries) {
        const previous = merged.get(entry.sessionId);
        if (previous?.retiredReason === "deleted" && entry.retiredReason === "archived") continue;
        merged.set(entry.sessionId, {
          ...entry,
          analytics: entry.analytics ?? previous?.analytics ?? null,
          contextUsage: entry.contextUsage ?? previous?.contextUsage ?? null,
        });
      }
      const file: LedgerFile = {
        version: LEDGER_VERSION,
        projectId,
        sessions: [...merged.values()],
      };
      const filename = this.filename(projectId);
      await fs.mkdir(this.directory, { recursive: true, mode: 0o700 });
      const temporary = `${filename}.${randomUUID()}.tmp`;
      await fs.writeFile(temporary, JSON.stringify(file), { mode: 0o600 });
      await fs.rename(temporary, filename);
    });
  }

  
  private enqueue(projectId: string, work: () => Promise<void>): Promise<void> {
    const previous = this.pending.get(projectId) ?? Promise.resolve();
    const next = previous.catch(() => {}).then(work);
    const settled = next.catch(() => {});
    this.pending.set(projectId, settled);
    void settled.then(() => {
      if (this.pending.get(projectId) === settled)
        this.pending.delete(projectId);
    });
    return next;
  }
}

export const retainedAnalyticsStore = new RetainedAnalyticsStore();
