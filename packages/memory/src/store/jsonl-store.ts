import {
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
  writeSync,
} from 'node:fs';
import path from 'node:path';
import type { MemoryRecord } from '../contracts.js';
import type { MemoryLogger } from '../ports.js';
import { silentLogger } from '../ports.js';




















export const SEGMENT_RECORDS = 512;
export const SEGMENT_BYTES = 1024 * 1024;

const UNREADABLE_LOCK_GRACE_MS = 5_000;







export class MemoryStoreReadOnlyError extends Error {
  readonly code = 'MEMORY_STORE_READ_ONLY';

  constructor() {
    super('memory store is open read-only');
    this.name = 'MemoryStoreReadOnlyError';
  }
}

interface Frame {
  v: 1;
  op: 'put' | 'delete';
  record?: MemoryRecord;
  id?: string;
}

export interface Snapshot {
  schema: 1;
  lastSegment: number;
  
  lastSegmentBytes?: number;
  count: number;
  digest: string;
}

export interface OpenResult {
  records: MemoryRecord[];
  readOnly: boolean;
  snapshot: Snapshot | null;
  quarantined: number;
}

export interface MemoryStoreOptions {
  rootDir: string;
  logger?: MemoryLogger;
  segmentRecords?: number;
  segmentBytes?: number;
  



  readOnly?: boolean;
  
  lockPidAlive?: (pid: number) => boolean;
}

function isPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

function digestOf(records: readonly MemoryRecord[]): string {
  
  let newest = '';
  for (const record of records) if (record.updatedAt > newest) newest = record.updatedAt;
  return `${records.length}:${newest}`;
}

export class MemoryStore {
  readonly dir: string;
  private readonly recordsDir: string;
  private readonly quarantineDir: string;
  private readonly snapshotPath: string;
  private readonly lockPath: string;
  private readonly logger: MemoryLogger;
  private readonly segmentRecords: number;
  private readonly segmentBytes: number;
  private readonly forceReadOnly: boolean;
  private readonly lockPidAlive: (pid: number) => boolean;
  private loaded = false;
  private readOnly = false;
  private lastSignature = '';
  private records = new Map<string, MemoryRecord>();
  private lastSegment = 0;
  private framesInSegment = 0;
  private mutationRevision = 0;
  private readonly queue: Array<() => void> = [];
  private writing = false;
  private warnedReadOnly = false;
  
  private snapshotDirty = false;

  constructor(options: MemoryStoreOptions) {
    this.dir = path.join(options.rootDir, 'memory');
    this.recordsDir = path.join(this.dir, 'records');
    this.quarantineDir = path.join(this.dir, 'quarantine');
    this.snapshotPath = path.join(this.dir, 'snapshot.json');
    this.lockPath = path.join(this.dir, 'lock');
    this.logger = options.logger ?? silentLogger;
    this.segmentRecords = options.segmentRecords ?? SEGMENT_RECORDS;
    this.segmentBytes = options.segmentBytes ?? SEGMENT_BYTES;
    this.forceReadOnly = options.readOnly === true;
    this.lockPidAlive = options.lockPidAlive ?? isPidAlive;
  }

  

  open(): OpenResult {
    mkdirSync(this.recordsDir, { recursive: true });
    mkdirSync(this.quarantineDir, { recursive: true });
    
    const readOnly = this.forceReadOnly || !this.acquireLock();
    this.readOnly = readOnly;
    const quarantined = this.replay();
    this.lastSignature = this.signature();
    this.loaded = true;
    const snapshot = this.readSnapshot();
    
    if (snapshot && this.snapshotIsCurrent(snapshot) && snapshot.count !== this.records.size) {
      this.logger.warn(
        `memory snapshot count ${snapshot.count} != replayed ${this.records.size}; using replay`,
      );
    }
    return {
      records: [...this.records.values()],
      readOnly,
      snapshot,
      quarantined,
    };
  }

  





  private acquireLock(): boolean {
    if (this.createLock()) return true;
    const existing = this.readLockOwner(this.lockPath);
    if (existing === process.pid) return true;
    if (existing === undefined) return this.createLock() || this.lockedOut(Number.NaN);
    if (Number.isInteger(existing) && this.lockPidAlive(existing)) return this.lockedOut(existing);
    if (!Number.isInteger(existing) && this.lockAgeMs() < UNREADABLE_LOCK_GRACE_MS)
      return this.lockedOut(existing);
    return this.takeOverStaleLock(existing);
  }

  private takeOverStaleLock(stale: number): boolean {
    const guard = `${this.lockPath}.takeover`;
    if (!this.createExclusive(guard)) {
      
      const holder = this.readLockOwner(guard);
      if (holder !== undefined && Number.isInteger(holder) && !this.lockPidAlive(holder))
        rmSync(guard, { force: true });
      return this.lockedOut(stale);
    }
    try {
      
      const current = this.readLockOwner(this.lockPath);
      if (current !== undefined && !Object.is(current, stale)) {
        if (current === process.pid) return true;
        return this.lockedOut(current);
      }
      if (current !== undefined) rmSync(this.lockPath, { force: true });
      return this.createLock() || this.lockedOut(this.readLockOwner(this.lockPath) ?? Number.NaN);
    } finally {
      rmSync(guard, { force: true });
    }
  }

  private createLock(): boolean {
    return this.createExclusive(this.lockPath);
  }

  
  private createExclusive(file: string): boolean {
    let fd: number;
    try {
      fd = openSync(file, 'wx');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') return false;
      throw error;
    }
    try {
      writeSync(fd, `${process.pid}\n`);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    return true;
  }

  private lockAgeMs(): number {
    try {
      return Date.now() - statSync(this.lockPath).mtimeMs;
    } catch {
      return Number.POSITIVE_INFINITY;
    }
  }

  private readLockOwner(file: string): number | undefined {
    try {
      return Number.parseInt(readFileSync(file, 'utf8').trim(), 10);
    } catch {
      return undefined;
    }
  }

  private lockedOut(owner: number): false {
    if (!this.warnedReadOnly) {
      this.warnedReadOnly = true;
      this.logger.warn(`memory store is locked by pid ${owner}; continuing read-only`);
    }
    return false;
  }

  release(): void {
    if (this.loaded && !this.readOnly && this.snapshotDirty) {
      try {
        this.writeSnapshot();
      } catch {
        
      }
    }
    if (existsSync(this.lockPath)) {
      const owner = Number.parseInt(readFileSync(this.lockPath, 'utf8').trim(), 10);
      if (owner === process.pid) unlinkSync(this.lockPath);
    }
  }

  

  private segmentNames(): string[] {
    if (!existsSync(this.recordsDir)) return [];
    return readdirSync(this.recordsDir)
      .filter((name) => /^\d{6}\.jsonl$/.test(name))
      .sort();
  }

  private replay(): number {
    this.records.clear();
    let quarantined = 0;
    const names = this.segmentNames();
    this.lastSegment = names.length ? Number.parseInt(names[names.length - 1], 10) : 0;

    const lastName = names.at(-1);
    this.framesInSegment = 0;
    for (const name of names) {
      const file = path.join(this.recordsDir, name);
      const raw = readFileSync(file, 'utf8');
      const complete = raw.endsWith('\n') ? raw : raw.slice(0, raw.lastIndexOf('\n') + 1);
      if (complete !== raw) {
        
        if (!this.readOnly) this.quarantine(`${name}.tail`, raw.slice(complete.length));
        quarantined += 1;
      }
      const isLast = name === lastName;
      for (const line of complete.split('\n')) {
        if (!line.trim()) continue;
        
        if (isLast) this.framesInSegment += 1;
        try {
          const frame = JSON.parse(line) as Frame;
          if (frame.op === 'put' && frame.record) this.records.set(frame.record.id, frame.record);
          else if (frame.op === 'delete' && frame.id) this.records.delete(frame.id);
          else throw new Error('unsupported frame');
        } catch {
          this.quarantine(`${name}.line`, line);
          quarantined += 1;
        }
      }
    }
    return quarantined;
  }

  private quarantine(name: string, content: string): void {
    if (!content) return;
    try {
      mkdirSync(this.quarantineDir, { recursive: true });
      const target = path.join(this.quarantineDir, `${Date.now()}-${name.replace(/\W+/g, '_')}`);
      writeFileSync(target, content, 'utf8');
    } catch {
    }
  }

  

  get all(): MemoryRecord[] {
    this.assertLoaded();
    return [...this.records.values()];
  }

  get size(): number {
    return this.records.size;
  }

  
  get revision(): number {
    return this.mutationRevision;
  }

  
  get isReadOnly(): boolean {
    return this.readOnly;
  }

  



  reloadIfChanged(): boolean {
    if (!this.loaded || !this.readOnly) return false;
    const signature = this.signature();
    if (signature === this.lastSignature) return false;
    this.lastSignature = signature;
    const quarantined = this.replay();
    if (quarantined) {
      this.logger.warn(
        `memory reload skipped ${quarantined} incomplete record(s)`,
      );
    }
    this.mutationRevision += 1;
    return true;
  }

  
  private signature(): string {
    const parts: string[] = [];
    for (const name of this.segmentNames()) {
      try {
        parts.push(`${name}:${statSync(path.join(this.recordsDir, name)).size}`);
      } catch {
        parts.push(`${name}:?`);
      }
    }
    return parts.join(',');
  }

  
  append(records: readonly MemoryRecord[]): void {
    this.assertLoaded();
    if (this.readOnly) throw new MemoryStoreReadOnlyError();
    if (!records.length) return;
    this.enqueue(() => {
      const file = this.ensureSegment();
      const fd = openSync(file, 'a');
      try {
        
        for (const record of records) {
          writeSync(fd, `${JSON.stringify({ v: 1, op: 'put', record } satisfies Frame)}\n`);
          this.records.set(record.id, record);
          this.framesInSegment += 1;
        }
        fsyncSync(fd);
      } finally {
        closeSync(fd);
      }
      this.snapshotDirty = true;
      this.rollIfNeeded(file);
      this.mutationRevision += 1;
    });
  }

  remove(id: string): void {
    this.assertLoaded();
    if (this.readOnly) throw new MemoryStoreReadOnlyError();
    this.enqueue(() => {
      const file = this.ensureSegment();
      const fd = openSync(file, 'a');
      try {
        writeSync(fd, `${JSON.stringify({ v: 1, op: 'delete', id } satisfies Frame)}\n`);
        fsyncSync(fd);
      } finally {
        closeSync(fd);
      }
      this.records.delete(id);
      this.framesInSegment += 1;
      this.snapshotDirty = true;
      this.rollIfNeeded(file);
      this.mutationRevision += 1;
    });
  }

  private enqueue(task: () => void): void {
    if (this.writing) {
      this.queue.push(task);
      return;
    }
    this.writing = true;
    try {
      task();
    } finally {
      this.writing = false;
      const next = this.queue.shift();
      if (next) this.enqueue(next);
    }
  }

  private assertLoaded(): void {
    if (!this.loaded) throw new Error('memory store used before open()');
  }

  private currentSegmentPath(): string {
    return path.join(this.recordsDir, `${String(this.lastSegment).padStart(6, '0')}.jsonl`);
  }

  private ensureSegment(): string {
    if (this.lastSegment === 0) this.rollSegment(1);
    const file = this.currentSegmentPath();
    if (!existsSync(file)) writeFileSync(file, '', 'utf8');
    return file;
  }

  private rollSegment(next: number): void {
    this.lastSegment = next;
    const file = this.currentSegmentPath();
    if (!existsSync(file)) writeFileSync(file, '', 'utf8');
  }

  private rollIfNeeded(file: string): void {
    let bytes = 0;
    try {
      bytes = statSync(file).size;
    } catch {
      bytes = 0;
    }
    if (bytes >= this.segmentBytes || this.framesInSegment >= this.segmentRecords) {
      this.rollSegment(this.lastSegment + 1);
      this.framesInSegment = 0;
      
      this.writeSnapshot();
    }
  }

  

  private readSnapshot(): Snapshot | null {
    if (!existsSync(this.snapshotPath)) return null;
    try {
      return JSON.parse(readFileSync(this.snapshotPath, 'utf8')) as Snapshot;
    } catch {
      this.quarantine('snapshot.json', readFileSync(this.snapshotPath, 'utf8'));
      return null;
    }
  }

  
  private snapshotIsCurrent(snapshot: Snapshot): boolean {
    if (snapshot.lastSegment !== this.lastSegment) return false;
    if (snapshot.lastSegmentBytes === undefined) return true;
    return snapshot.lastSegmentBytes === this.segmentSize(this.currentSegmentPath());
  }

  private segmentSize(file: string): number {
    try {
      return statSync(file).size;
    } catch {
      return 0;
    }
  }

  private writeSnapshot(): void {
    const snapshot: Snapshot = {
      schema: 1,
      lastSegment: this.lastSegment,
      lastSegmentBytes: this.segmentSize(this.currentSegmentPath()),
      count: this.records.size,
      digest: digestOf([...this.records.values()]),
    };
    const tmp = `${this.snapshotPath}.tmp`;
    writeFileSync(tmp, `${JSON.stringify(snapshot)}\n`, 'utf8');
    renameSync(tmp, this.snapshotPath);
    this.snapshotDirty = false;
  }

  

  
  compact(): { before: number; after: number; segments: number } {
    this.assertLoaded();
    const before = this.records.size;
    const keep = [...this.records.values()].filter((record) => record.status === 'active');
    const nextDir = path.join(this.dir, 'records.next');
    const retiredDir = path.join(this.dir, 'records.retired');

    rmSync(nextDir, { recursive: true, force: true });
    mkdirSync(nextDir, { recursive: true });
    const file = path.join(nextDir, '000001.jsonl');
    const fd = openSync(file, 'w');
    try {
      for (const record of keep) {
        writeSync(fd, `${JSON.stringify({ v: 1, op: 'put', record })}\n`);
      }
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }

    rmSync(retiredDir, { recursive: true, force: true });
    renameSync(this.recordsDir, retiredDir);
    renameSync(nextDir, this.recordsDir);
    rmSync(retiredDir, { recursive: true, force: true });

    this.records = new Map(keep.map((record) => [record.id, record]));
    this.lastSegment = 1;
    this.writeSnapshot();
    this.mutationRevision += 1;
    return { before, after: keep.length, segments: this.segmentNames().length };
  }
}
