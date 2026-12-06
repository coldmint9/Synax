































import { positiveInteger, readStorageFlags } from './storage-diagnostic-cli.js';
import { formatBytes, formatCount, formatPercent } from './storage-report-format.js';
import { cp, lstat, mkdir, mkdtemp, open, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import type { FileHandle } from 'node:fs/promises';
import type { Dirent, Stats } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import { DATA_ROOT } from '../services/local-node/infrastructure/runtime/env.js';


const FRAME_HEADER_BYTES = 4;

const MAX_FRAME_BYTES = 4 * 1024 * 1024;

const HEAD_SCAN_BYTES = 1024;

const READ_WINDOW_BYTES = 256 * 1024;

const SESSION_CONCURRENCY = 8;

const ALLOCATION_BLOCK = 4096;

const FAMILY_ORDER = [
  'events-v2/log',
  'events-v2/other',
  'history/history-v2.000000',
  'history/blobs',
  'history/history-index.bin',
  'runtime-checkpoint.bin',
  'snapshots/*.snap',
  'list-summary.json',
  'other',
] as const;

export type FamilyId = (typeof FAMILY_ORDER)[number];


export const V3_FAMILY_ORDER = [
  'log/blocks',
  'log/index',
  'index.bin',
  'runtime.ckpt',
  'history.ckpt',
  'meta.json',
  'other',
] as const;

export type V3FamilyId = (typeof V3_FAMILY_ORDER)[number];


export type StoreLayout = 'v2' | 'v3';


const BLOCK_INDEX_HEADER_BYTES = 32;
const BLOCK_INDEX_MAGIC = 'ZIDX';
const BLOCK_INDEX_VERSION = 1;

const REVISION_INDEX_HEADER_BYTES = 16;
const REVISION_INDEX_MAGIC = 'VIDX';
const REVISION_INDEX_VERSION = 1;

const V3_SESSIONS_PARENT = 'runtime-sidecar';
const V3_LOG_DIR = 'log';





const V3_IMPORT_TEMP_PREFIX = '.import-';

export interface FamilyStat {
  family: FamilyId | V3FamilyId;
  bytes: number;
  files: number;
  frames: number;
}


export interface SessionV3Detail {
  logBytes: number;
  logIndexBytes: number;
  blocks: number | null;
  logicalBytes: number | null;
  runtimeCheckpoint: boolean;
  historyCheckpoint: boolean;
  hasRow: boolean;
  




  projectsNoRow: boolean;
  rev: number | null;
}

export interface SessionStat {
  id: string;
  shard: string;
  bytes: number;
  files: number;
  frames: number;
  share: number;
  
  v3?: SessionV3Detail;
}

export interface FrameReport {
  total: number;
  
  plainSegmentBytes: number;
  byTag: Record<string, number>;
  events: { total: number; byKind: Record<string, number> };
  historyObjects: { total: number; byKind: Record<string, number> };
  scannedFiles: number;
  unparsedFrames: number;
  tornFiles: number;
  tornBytes: number;
}

export interface AppendStreamPerf {
  sessions: number;
  concurrency: number;
  batchesPerSession: number;
  payloadBytes: number;
  operations: number;
  
  p50Ms: number | null;
  p95Ms: number | null;
  p99Ms: number | null;
  maxMs: number | null;
}






export interface OpenSurfacePerf {
  sessionId: string | null;
  
  bytes: number;
  metaBytes: number;
  logIndexHeaderBytes: number;
  indexHeaderBytes: number;
  
  missing: string[];
  ms: number | null;
  error: string | null;
}

export interface PerfResult {
  layout: StoreLayout;
  appendStream: AppendStreamPerf;
  
  coldOpen: { sessionId: string | null; bytes: number; ms: number | null; error: string | null } | null;
  
  openSurface: OpenSurfacePerf | null;
  supervisorStartMs: number | null;
  scratch: 'os.tmpdir';
  errors: string[];
  
  archiveNote: string;
}


export interface V3Report {
  sessions: number;
  
  framesKnown: number;
  framesUnknown: number;
  blocks: number;
  logicalBytes: number;
  checkpoints: { runtime: number; history: number; both: number; missing: number };
  rows: { present: number; missing: number };
}

export interface StorageReport {
  schema: 1;
  generatedAt: string;
  layout: StoreLayout;
  root: { dataRoot: string; sessionsDir: string; exists: boolean };
  scan: { elapsedMs: number; scannedFiles: number; concurrency: number };
  totals: { sessions: number; files: number; bytes: number; allocatedBytes: number; frames: number };
  families: FamilyStat[];
  frames: FrameReport;
  sessions: { count: number; top: SessionStat[]; topShare: number };
  v3?: V3Report;
  warnings: string[];
  perf?: PerfResult;
}

export interface ScanStoreOptions {
  
  dataRoot?: string;
  
  sessionsDir?: string;
  
  layout?: StoreLayout;
  
  top?: number;
}

export interface FrameScan {
  frames: number;
  byTag: Map<string, number>;
  events: Map<string, number>;
  historyObjects: Map<string, number>;
  unparsedFrames: number;
  torn: boolean;
  bytes: number;
  end: number;
}

const SEGMENT_LOG_NAME = /^(?:log|history|history-v2)\.\d{6}$/;


export function classifyStoreFile(parts: readonly string[]): { family: FamilyId; seglog: boolean } {
  const name = parts[parts.length - 1] ?? '';
  if (parts[0] === 'events-v2' && parts.length === 3) {
    if (/^log\.\d{6}$/.test(name)) return { family: 'events-v2/log', seglog: true };
    
    return { family: 'events-v2/other', seglog: SEGMENT_LOG_NAME.test(name) };
  }
  if (parts[0] === 'history' && parts.length >= 2) {
    if (parts.length === 2 && /^history-v2\.\d{6}$/.test(name)) {
      return { family: 'history/history-v2.000000', seglog: true };
    }
    if (parts.length === 2 && name === 'history-index.bin') {
      return { family: 'history/history-index.bin', seglog: false };
    }
    if (parts[1] === 'blobs') return { family: 'history/blobs', seglog: false };
    return { family: 'other', seglog: SEGMENT_LOG_NAME.test(name) };
  }
  if (parts.length === 1) {
    if (name === 'runtime-checkpoint.bin') return { family: 'runtime-checkpoint.bin', seglog: false };
    if (name === 'list-summary.json') return { family: 'list-summary.json', seglog: false };
  }
  if (parts[0] === 'snapshots' && name.endsWith('.snap')) {
    return { family: 'snapshots/*.snap', seglog: false };
  }
  return { family: 'other', seglog: SEGMENT_LOG_NAME.test(name) };
}





class FrameWindow {
  private readonly buffer = Buffer.allocUnsafe(READ_WINDOW_BYTES + HEAD_SCAN_BYTES + FRAME_HEADER_BYTES);
  private start = 0;
  private length = 0;

  constructor(private readonly file: FileHandle, private readonly size: number) {}

  
  async view(offset: number, length: number): Promise<Buffer> {
    if (offset < this.start || offset + length > this.start + this.length) {
      const want = Math.min(this.buffer.length, this.size - offset);
      if (want <= 0) return Buffer.alloc(0);
      const { bytesRead } = await this.file.read(this.buffer, 0, want, offset);
      this.start = offset;
      this.length = bytesRead;
    }
    const begin = offset - this.start;
    return this.buffer.subarray(begin, Math.min(begin + length, this.length));
  }
}


function readStringField(head: string, key: string): string | null {
  const needle = `"${key}":"`;
  const opened = head.indexOf(needle);
  if (opened < 0) return null;
  const valueStart = opened + needle.length;
  const closed = head.indexOf('"', valueStart);
  if (closed < 0) return null;
  const value = head.slice(valueStart, closed);
  return value.includes('\\') ? null : value;
}

function increment(counts: Map<string, number>, key: string): void {
  counts.set(key, (counts.get(key) ?? 0) + 1);
}

function mergeCounts(target: Map<string, number>, source: Map<string, number>): void {
  for (const [key, value] of source) target.set(key, (target.get(key) ?? 0) + value);
}


export async function scanFrameFile(filePath: string): Promise<FrameScan> {
  const handle = await open(filePath, 'r');
  try {
    const { size } = await handle.stat();
    const window = new FrameWindow(handle, size);
    const byTag = new Map<string, number>();
    const events = new Map<string, number>();
    const historyObjects = new Map<string, number>();
    let frames = 0;
    let unparsedFrames = 0;
    let position = 0;
    while (position + FRAME_HEADER_BYTES <= size) {
      const header = await window.view(position, FRAME_HEADER_BYTES);
      if (header.length < FRAME_HEADER_BYTES) break;
      const length = header.readUInt32LE(0);
      if (length === 0 || length > MAX_FRAME_BYTES) break;
      const payloadStart = position + FRAME_HEADER_BYTES;
      if (payloadStart + length > size) break;
      const head = (await window.view(payloadStart, Math.min(length, HEAD_SCAN_BYTES))).toString('latin1');
      const tag = readStringField(head, 't');
      if (tag === null) {
        unparsedFrames += 1;
      } else {
        increment(byTag, tag);
        if (tag === 'event') {
          const kind = readStringField(head, 'k');
          if (kind !== null) increment(events, kind);
        } else if (tag === 'history_object') {
          const kind = readStringField(head, 'kind');
          if (kind !== null) increment(historyObjects, kind);
        }
      }
      frames += 1;
      position = payloadStart + length;
    }
    return {
      frames,
      byTag,
      events,
      historyObjects,
      unparsedFrames,
      torn: position !== size,
      bytes: size,
      end: position,
    };
  } finally {
    await handle.close();
  }
}

function emptyFrameReport(): FrameReport {
  return {
    total: 0,
    plainSegmentBytes: 0,
    byTag: {},
    events: { total: 0, byKind: {} },
    historyObjects: { total: 0, byKind: {} },
    scannedFiles: 0,
    unparsedFrames: 0,
    tornFiles: 0,
    tornBytes: 0,
  };
}

function emptyFamilies(): FamilyStat[] {
  return FAMILY_ORDER.map(family => ({ family, bytes: 0, files: 0, frames: 0 }));
}

function emptyV3Families(): FamilyStat[] {
  return V3_FAMILY_ORDER.map(family => ({ family, bytes: 0, files: 0, frames: 0 }));
}

function emptyReport(dataRoot: string, sessionsDir: string, layout: StoreLayout): StorageReport {
  return {
    schema: 1,
    generatedAt: new Date().toISOString(),
    layout,
    root: { dataRoot, sessionsDir, exists: false },
    scan: { elapsedMs: 0, scannedFiles: 0, concurrency: SESSION_CONCURRENCY },
    totals: { sessions: 0, files: 0, bytes: 0, allocatedBytes: 0, frames: 0 },
    families: layout === 'v3' ? emptyV3Families() : emptyFamilies(),
    frames: emptyFrameReport(),
    sessions: { count: 0, top: [], topShare: 0 },
    warnings: [],
  };
}

function sortedRecord(counts: Map<string, number>): Record<string, number> {
  return Object.fromEntries([...counts].sort((left, right) => right[1] - left[1] || left[0].localeCompare(right[0])));
}

function round(value: number): number {
  return Math.round(value * 1000) / 1000;
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function allocated(size: number): number {
  return Math.ceil(size / ALLOCATION_BLOCK) * ALLOCATION_BLOCK;
}

async function mapConcurrent<T, R>(items: readonly T[], limit: number, worker: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const runners = Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, async () => {
    for (;;) {
      const index = next;
      next += 1;
      if (index >= items.length) return;
      results[index] = await worker(items[index]);
    }
  });
  await Promise.all(runners);
  return results;
}

interface SessionScan {
  id: string;
  shard: string;
  families: Map<FamilyId, { bytes: number; files: number; frames: number }>;
  bytes: number;
  files: number;
  frames: number;
  plainSegmentBytes: number;
  allocatedBytes: number;
  byTag: Map<string, number>;
  events: Map<string, number>;
  historyObjects: Map<string, number>;
  scannedFiles: number;
  unparsedFrames: number;
  tornFiles: number;
  tornBytes: number;
}

function emptySessionScan(shard: string, id: string): SessionScan {
  return {
    id,
    shard,
    families: new Map(),
    bytes: 0,
    files: 0,
    frames: 0,
    plainSegmentBytes: 0,
    allocatedBytes: 0,
    byTag: new Map(),
    events: new Map(),
    historyObjects: new Map(),
    scannedFiles: 0,
    unparsedFrames: 0,
    tornFiles: 0,
    tornBytes: 0,
  };
}

function addFamily(scan: SessionScan, family: FamilyId, bytes: number, files: number, frames: number): void {
  const current = scan.families.get(family) ?? { bytes: 0, files: 0, frames: 0 };
  current.bytes += bytes;
  current.files += files;
  current.frames += frames;
  scan.families.set(family, current);
}

async function scanSession(
  directory: string,
  shard: string,
  id: string,
  warn: (notice: string) => void,
): Promise<SessionScan> {
  const scan = emptySessionScan(shard, id);
  const pending: Array<{ directory: string; parts: string[] }> = [{ directory, parts: [] }];
  while (pending.length > 0) {
    const current = pending.pop();
    if (!current) break;
    let entries;
    try {
      entries = await readdir(current.directory, { withFileTypes: true });
    } catch (error) {
      warn(`cannot list ${current.directory}: ${message(error)}`);
      continue;
    }
    for (const entry of entries) {
      const full = path.join(current.directory, entry.name);
      const parts = [...current.parts, entry.name];
      if (entry.isDirectory()) {
        pending.push({ directory: full, parts });
        continue;
      }
      let size: number;
      try {
        
        size = Number((await lstat(full)).size);
      } catch (error) {
        warn(`cannot stat ${full}: ${message(error)}`);
        continue;
      }
      const { family, seglog } = classifyStoreFile(parts);
      scan.bytes += size;
      scan.files += 1;
      scan.allocatedBytes += allocated(size);
      addFamily(scan, family, size, 1, 0);
      if (!seglog) continue;
      try {
        const frames = await scanFrameFile(full);
        scan.scannedFiles += 1;
        scan.frames += frames.frames;
        scan.plainSegmentBytes += frames.bytes;
        scan.unparsedFrames += frames.unparsedFrames;
        if (frames.torn) {
          scan.tornFiles += 1;
          scan.tornBytes += frames.bytes - frames.end;
        }
        addFamily(scan, family, 0, 0, frames.frames);
        mergeCounts(scan.byTag, frames.byTag);
        mergeCounts(scan.events, frames.events);
        mergeCounts(scan.historyObjects, frames.historyObjects);
      } catch (error) {
        warn(`cannot read frames of ${full}: ${message(error)}`);
      }
    }
  }
  return scan;
}


async function readPrefix(filePath: string, length: number): Promise<Buffer | null> {
  let handle: FileHandle;
  try {
    handle = await open(filePath, 'r');
  } catch {
    return null;
  }
  try {
    const buffer = Buffer.allocUnsafe(length);
    const { bytesRead } = await handle.read(buffer, 0, length, 0);
    return bytesRead === length ? buffer : null;
  } catch {
    return null;
  } finally {
    await handle.close();
  }
}

export interface BlockIndexHeader {
  
  blocks: number;
  
  coveredBytes: number;
  
  tailStartBytes: number;
}






export async function readBlockIndexHeader(filePath: string): Promise<BlockIndexHeader | null> {
  const buffer = await readPrefix(filePath, BLOCK_INDEX_HEADER_BYTES);
  if (buffer === null) return null;
  if (buffer.toString('latin1', 0, 4) !== BLOCK_INDEX_MAGIC) return null;
  if (buffer.readUInt16LE(4) !== BLOCK_INDEX_VERSION) return null;
  return {
    blocks: buffer.readUInt32LE(8),
    coveredBytes: Number(buffer.readBigUInt64LE(16)),
    tailStartBytes: Number(buffer.readBigUInt64LE(24)),
  };
}

export interface RevisionIndexHeader {
  
  revisions: number;
}


export async function readRevisionIndexHeader(filePath: string): Promise<RevisionIndexHeader | null> {
  const buffer = await readPrefix(filePath, REVISION_INDEX_HEADER_BYTES);
  if (buffer === null) return null;
  if (buffer.toString('latin1', 0, 4) !== REVISION_INDEX_MAGIC) return null;
  if (buffer.readUInt16LE(4) !== REVISION_INDEX_VERSION) return null;
  return { revisions: buffer.readUInt32LE(8) };
}


export function classifyV3File(parts: readonly string[]): V3FamilyId {
  const name = parts[parts.length - 1] ?? '';
  if (parts.length === 2 && parts[0] === V3_LOG_DIR) {
    if (/^\d{6}$/.test(name)) return 'log/blocks';
    if (/^\d{6}\.idx(?:\.next)?$/.test(name)) return 'log/index';
    return 'other';
  }
  if (parts.length === 1) {
    if (name === 'meta.json') return 'meta.json';
    if (name === 'index.bin') return 'index.bin';
    if (name === 'runtime.ckpt') return 'runtime.ckpt';
    if (name === 'history.ckpt') return 'history.ckpt';
  }
  return 'other';
}

export interface V3SessionScan {
  id: string;
  shard: string;
  directory: string;
  bytes: number;
  files: number;
  allocatedBytes: number;
  
  logBytes: number;
  
  logIndexBytes: number;
  metaBytes: number;
  indexBytes: number;
  blocks: number | null;
  logicalBytes: number | null;
  
  frames: number | null;
  rev: number | null;
  hasRow: boolean;
  





  metaState: V3MetaState;
  runtimeCheckpoint: boolean;
  historyCheckpoint: boolean;
  families: Record<V3FamilyId, { bytes: number; files: number }>;
}

export type V3MetaState = 'ok' | 'missing' | 'invalid';

function emptyV3SessionFamilies(): Record<V3FamilyId, { bytes: number; files: number }> {
  return Object.fromEntries(V3_FAMILY_ORDER.map(family => [family, { bytes: 0, files: 0 }])) as Record<
    V3FamilyId,
    { bytes: number; files: number }
  >;
}

interface V3Meta {
  rev: number | null;
  hasRow: boolean;
  projectsNoRow: boolean;
  state: V3MetaState;
}






async function readV3Meta(directory: string, warn: (notice: string) => void): Promise<V3Meta> {
  let text: string;
  try {
    text = await readFile(path.join(directory, 'meta.json'), 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      warn(`cannot read ${path.join(directory, 'meta.json')}: ${message(error)}`);
      return { rev: null, hasRow: false, projectsNoRow: false, state: 'invalid' };
    }
    return { rev: null, hasRow: false, projectsNoRow: false, state: 'missing' };
  }
  try {
    const parsed: unknown = JSON.parse(text);
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      warn(`cannot parse ${path.join(directory, 'meta.json')}: not a JSON object`);
      return { rev: null, hasRow: false, projectsNoRow: false, state: 'invalid' };
    }
    const record = parsed as Record<string, unknown>;
    const rev = typeof record.rev === 'number' && Number.isFinite(record.rev) ? record.rev : null;
    const hasRow = Object.prototype.hasOwnProperty.call(record, 'row') && record.row !== null;
    const noRowRev = typeof record.noRowRev === 'number' ? record.noRowRev : null;
    const projectsNoRow = !hasRow && noRowRev !== null && noRowRev === rev;
    return { rev, hasRow, projectsNoRow, state: 'ok' };
  } catch (error) {
    warn(`cannot parse ${path.join(directory, 'meta.json')}: ${message(error)}`);
    return { rev: null, hasRow: false, projectsNoRow: false, state: 'invalid' };
  }
}





async function scanV3Session(
  directory: string,
  shard: string,
  id: string,
  warn: (notice: string) => void,
): Promise<V3SessionScan> {
  const scan: V3SessionScan = {
    id,
    shard,
    directory,
    bytes: 0,
    files: 0,
    allocatedBytes: 0,
    logBytes: 0,
    logIndexBytes: 0,
    metaBytes: 0,
    indexBytes: 0,
    blocks: null,
    logicalBytes: null,
    frames: null,
    rev: null,
    hasRow: false,
    projectsNoRow: false,
    metaState: 'missing',
    runtimeCheckpoint: false,
    historyCheckpoint: false,
    families: emptyV3SessionFamilies(),
  };
  const pending: Array<{ directory: string; parts: string[] }> = [{ directory, parts: [] }];
  
  const blockIndexes = new Map<string, { idx?: string; next?: string }>();
  while (pending.length > 0) {
    const current = pending.pop();
    if (!current) break;
    let entries: Dirent[];
    try {
      entries = await readdir(current.directory, { withFileTypes: true });
    } catch (error) {
      warn(`cannot list ${current.directory}: ${message(error)}`);
      continue;
    }
    for (const entry of entries) {
      const full = path.join(current.directory, entry.name);
      const parts = [...current.parts, entry.name];
      if (entry.isDirectory()) {
        pending.push({ directory: full, parts });
        continue;
      }
      let size: number;
      try {
        size = Number((await lstat(full)).size);
      } catch (error) {
        warn(`cannot stat ${full}: ${message(error)}`);
        continue;
      }
      const family = classifyV3File(parts);
      scan.bytes += size;
      scan.files += 1;
      scan.allocatedBytes += allocated(size);
      scan.families[family].bytes += size;
      scan.families[family].files += 1;
      switch (family) {
        case 'log/blocks':
          scan.logBytes += size;
          break;
        case 'log/index': {
          scan.logIndexBytes += size;
          const name = parts[parts.length - 1] ?? '';
          const segment = name.replace(/\.idx(?:\.next)?$/, '');
          const slot = blockIndexes.get(segment) ?? {};
          if (name.endsWith('.idx.next')) slot.next = full;
          else slot.idx = full;
          blockIndexes.set(segment, slot);
          break;
        }
        case 'meta.json':
          scan.metaBytes += size;
          break;
        case 'index.bin':
          scan.indexBytes += size;
          break;
        case 'runtime.ckpt':
          scan.runtimeCheckpoint = true;
          break;
        case 'history.ckpt':
          scan.historyCheckpoint = true;
          break;
        default:
          break;
      }
    }
  }

  let blocks = 0;
  let logicalBytes = 0;
  let indexed = false;
  for (const [, slot] of [...blockIndexes].sort(([left], [right]) => left.localeCompare(right))) {
    const header = await readBlockIndexHeader(slot.next ?? slot.idx ?? '');
    if (header === null) continue;
    indexed = true;
    blocks += header.blocks;
    logicalBytes += header.coveredBytes;
  }
  if (indexed) {
    scan.blocks = blocks;
    scan.logicalBytes = logicalBytes;
  }

  const revision = scan.indexBytes > 0
    ? await readRevisionIndexHeader(path.join(directory, 'index.bin'))
    : null;
  scan.frames = revision?.revisions ?? null;

  const meta = await readV3Meta(directory, warn);
  scan.rev = meta.rev;
  scan.hasRow = meta.hasRow;
  scan.projectsNoRow = meta.projectsNoRow;
  scan.metaState = meta.state;
  return scan;
}

export interface V3SessionsScan {
  sessions: V3SessionScan[];
  strayBytes: number;
  strayFiles: number;
  strayAllocatedBytes: number;
  warnings: string[];
}







export async function scanV3Sessions(
  sessionsDir: string,
  options: { concurrency?: number } = {},
): Promise<V3SessionsScan> {
  const result: V3SessionsScan = { sessions: [], strayBytes: 0, strayFiles: 0, strayAllocatedBytes: 0, warnings: [] };
  const warn = (notice: string): void => {
    if (result.warnings.length < 100) result.warnings.push(notice);
  };
  let rootEntries: Dirent[];
  try {
    rootEntries = await readdir(sessionsDir, { withFileTypes: true });
  } catch (error) {
    warn(`cannot list ${sessionsDir}: ${message(error)}`);
    return result;
  }
  const targets: Array<{ shard: string; id: string; directory: string }> = [];
  const countStray = async (full: string): Promise<void> => {
    try {
      const size = Number((await lstat(full)).size);
      result.strayBytes += size;
      result.strayFiles += 1;
      result.strayAllocatedBytes += allocated(size);
    } catch (error) {
      warn(`cannot stat ${full}: ${message(error)}`);
    }
  };
  for (const entry of rootEntries) {
    if (entry.name.startsWith(V3_IMPORT_TEMP_PREFIX)) continue;
    const full = path.join(sessionsDir, entry.name);
    if (!entry.isDirectory()) {
      await countStray(full);
      continue;
    }
    let entries: Dirent[];
    try {
      entries = await readdir(full, { withFileTypes: true });
    } catch (error) {
      warn(`cannot list ${full}: ${message(error)}`);
      continue;
    }
    for (const child of entries) {
      if (child.name.startsWith(V3_IMPORT_TEMP_PREFIX)) continue;
      const childPath = path.join(full, child.name);
      if (child.isDirectory()) {
        targets.push({ shard: entry.name, id: child.name, directory: childPath });
        continue;
      }
      await countStray(childPath);
    }
  }
  result.sessions = await mapConcurrent(targets, options.concurrency ?? SESSION_CONCURRENCY, target =>
    scanV3Session(target.directory, target.shard, target.id, warn));
  result.sessions.sort((left, right) => right.bytes - left.bytes || left.id.localeCompare(right.id));
  return result;
}


export async function resolveStoreLayout(
  dataRoot: string,
  sessionsDir?: string,
  layoutOverride?: StoreLayout,
): Promise<{ layout: StoreLayout; sessionsDir: string }> {
  if (sessionsDir !== undefined) {
    const resolved = path.resolve(sessionsDir);
    return { layout: layoutOverride ?? (path.basename(path.dirname(resolved)) === 'jsonl' ? 'v2' : 'v3'), sessionsDir: resolved };
  }
  const root = path.resolve(dataRoot);
  const v3Sessions = path.join(root, V3_SESSIONS_PARENT, 'sessions');
  try {
    const info = await lstat(v3Sessions);
    if (info.isDirectory()) return { layout: 'v3', sessionsDir: v3Sessions };
  } catch {
  }
  return { layout: layoutOverride ?? 'v2', sessionsDir: path.join(root, V3_SESSIONS_PARENT, 'jsonl', 'sessions') };
}


async function scanV3Store(
  report: StorageReport,
  sessionsDir: string,
  top: number,
  warn: (notice: string) => void,
): Promise<void> {
  const scan = await scanV3Sessions(sessionsDir);
  for (const notice of scan.warnings) warn(notice);
  report.totals.files = scan.strayFiles;
  report.totals.bytes = scan.strayBytes;
  report.totals.allocatedBytes = scan.strayAllocatedBytes;
  const families = new Map<V3FamilyId, FamilyStat>(
    V3_FAMILY_ORDER.map((family): [V3FamilyId, FamilyStat] => [family, { family, bytes: 0, files: 0, frames: 0 }]),
  );
  const v3: V3Report = {
    sessions: 0,
    framesKnown: 0,
    framesUnknown: 0,
    blocks: 0,
    logicalBytes: 0,
    checkpoints: { runtime: 0, history: 0, both: 0, missing: 0 },
    rows: { present: 0, missing: 0 },
  };
  const sessions: SessionStat[] = [];
  for (const entry of scan.sessions) {
    report.totals.sessions += 1;
    report.totals.files += entry.files;
    report.totals.bytes += entry.bytes;
    report.totals.allocatedBytes += entry.allocatedBytes;
    report.totals.frames += entry.frames ?? 0;
    for (const family of V3_FAMILY_ORDER) {
      const target = families.get(family);
      if (!target) continue;
      target.bytes += entry.families[family].bytes;
      target.files += entry.families[family].files;
    }
    v3.sessions += 1;
    if (entry.frames === null) v3.framesUnknown += 1;
    else v3.framesKnown += 1;
    v3.blocks += entry.blocks ?? 0;
    v3.logicalBytes += entry.logicalBytes ?? 0;
    if (entry.runtimeCheckpoint) v3.checkpoints.runtime += 1;
    if (entry.historyCheckpoint) v3.checkpoints.history += 1;
    if (entry.runtimeCheckpoint && entry.historyCheckpoint) v3.checkpoints.both += 1;
    else v3.checkpoints.missing += 1;
    if (entry.hasRow) v3.rows.present += 1;
    else v3.rows.missing += 1;
    sessions.push({
      id: entry.id,
      shard: entry.shard,
      bytes: entry.bytes,
      files: entry.files,
      frames: entry.frames ?? 0,
      share: 0,
      v3: {
        logBytes: entry.logBytes,
        logIndexBytes: entry.logIndexBytes,
        blocks: entry.blocks,
        logicalBytes: entry.logicalBytes,
        runtimeCheckpoint: entry.runtimeCheckpoint,
        historyCheckpoint: entry.historyCheckpoint,
        hasRow: entry.hasRow,
        rev: entry.rev,
      },
    });
  }
  report.families = [...families.values()];
  sessions.sort((left, right) => right.bytes - left.bytes || left.id.localeCompare(right.id));
  const totalBytes = report.totals.bytes;
  for (const session of sessions) session.share = totalBytes > 0 ? session.bytes / totalBytes : 0;
  const leading = sessions.slice(0, top);
  report.sessions = {
    count: sessions.length,
    top: leading,
    topShare: totalBytes > 0 ? leading.reduce((sum, session) => sum + session.bytes, 0) / totalBytes : 0,
  };
  report.v3 = v3;
}


export async function scanStore(options: ScanStoreOptions = {}): Promise<StorageReport> {
  const dataRoot = path.resolve(options.dataRoot ?? DATA_ROOT);
  const resolved = await resolveStoreLayout(dataRoot, options.sessionsDir, options.layout);
  const sessionsDir = resolved.sessionsDir;
  const top = Math.max(1, Math.floor(options.top ?? 20));
  const report = emptyReport(dataRoot, sessionsDir, resolved.layout);
  const warn = (notice: string): void => {
    if (report.warnings.length < 100) report.warnings.push(notice);
  };
  const startedAt = performance.now();
  let rootInfo: Stats;
  try {
    rootInfo = await lstat(sessionsDir);
  } catch {
    warn(`sessions directory not found: ${sessionsDir}`);
    report.scan.elapsedMs = round(performance.now() - startedAt);
    return report;
  }
  if (!rootInfo.isDirectory()) {
    warn(`sessions path is not a directory: ${sessionsDir}`);
    report.scan.elapsedMs = round(performance.now() - startedAt);
    return report;
  }
  report.root.exists = true;

  if (resolved.layout === 'v3') {
    await scanV3Store(report, sessionsDir, top, warn);
    report.scan.elapsedMs = round(performance.now() - startedAt);
    return report;
  }

  const families = new Map<FamilyId, FamilyStat>(
    FAMILY_ORDER.map((family): [FamilyId, FamilyStat] => [family, { family, bytes: 0, files: 0, frames: 0 }]),
  );
  const byTag = new Map<string, number>();
  const events = new Map<string, number>();
  const historyObjects = new Map<string, number>();
  const addStray = (family: FamilyId, size: number): void => {
    const target = families.get(family);
    if (!target) return;
    target.bytes += size;
    target.files += 1;
    report.totals.files += 1;
    report.totals.bytes += size;
    report.totals.allocatedBytes += allocated(size);
  };

  let rootEntries: Dirent[];
  try {
    rootEntries = await readdir(sessionsDir, { withFileTypes: true });
  } catch (error) {
    warn(`cannot list ${sessionsDir}: ${message(error)}`);
    report.scan.elapsedMs = round(performance.now() - startedAt);
    return report;
  }
  const shards = rootEntries.filter(entry => entry.isDirectory()).map(entry => entry.name).sort();
  for (const entry of rootEntries.filter(item => !item.isDirectory())) {
    try {
      addStray('other', Number((await lstat(path.join(sessionsDir, entry.name))).size));
    } catch (error) {
      warn(`cannot stat ${entry.name}: ${message(error)}`);
    }
  }

  const targets: Array<{ shard: string; id: string; directory: string }> = [];
  for (const shard of shards) {
    const shardDir = path.join(sessionsDir, shard);
    let entries: Dirent[];
    try {
      entries = await readdir(shardDir, { withFileTypes: true });
    } catch (error) {
      warn(`cannot list ${shardDir}: ${message(error)}`);
      continue;
    }
    for (const entry of entries) {
      const full = path.join(shardDir, entry.name);
      if (entry.isDirectory()) {
        targets.push({ shard, id: entry.name, directory: full });
        continue;
      }
      try {
        addStray('other', Number((await lstat(full)).size));
      } catch (error) {
        warn(`cannot stat ${full}: ${message(error)}`);
      }
    }
  }

  const scans = await mapConcurrent(targets, SESSION_CONCURRENCY, target =>
    scanSession(target.directory, target.shard, target.id, warn));
  const sessions: SessionStat[] = [];
  for (const scan of scans) {
    report.totals.sessions += 1;
    report.totals.files += scan.files;
    report.totals.bytes += scan.bytes;
    report.totals.allocatedBytes += scan.allocatedBytes;
    report.totals.frames += scan.frames;
    report.frames.scannedFiles += scan.scannedFiles;
    report.frames.plainSegmentBytes += scan.plainSegmentBytes;
    report.frames.unparsedFrames += scan.unparsedFrames;
    report.frames.tornFiles += scan.tornFiles;
    report.frames.tornBytes += scan.tornBytes;
    for (const [family, stat] of scan.families) {
      const target = families.get(family);
      if (!target) continue;
      target.bytes += stat.bytes;
      target.files += stat.files;
      target.frames += stat.frames;
    }
    mergeCounts(byTag, scan.byTag);
    mergeCounts(events, scan.events);
    mergeCounts(historyObjects, scan.historyObjects);
    sessions.push({ id: scan.id, shard: scan.shard, bytes: scan.bytes, files: scan.files, frames: scan.frames, share: 0 });
  }

  report.families = [...families.values()];
  report.frames.total = report.totals.frames;
  report.frames.byTag = sortedRecord(byTag);
  report.frames.events = {
    total: [...events.values()].reduce((sum, value) => sum + value, 0),
    byKind: sortedRecord(events),
  };
  report.frames.historyObjects = {
    total: [...historyObjects.values()].reduce((sum, value) => sum + value, 0),
    byKind: sortedRecord(historyObjects),
  };
  sessions.sort((left, right) => right.bytes - left.bytes || left.id.localeCompare(right.id));
  const totalBytes = report.totals.bytes;
  for (const session of sessions) session.share = totalBytes > 0 ? session.bytes / totalBytes : 0;
  const leading = sessions.slice(0, top);
  report.sessions = {
    count: sessions.length,
    top: leading,
    topShare: totalBytes > 0 ? leading.reduce((sum, session) => sum + session.bytes, 0) / totalBytes : 0,
  };
  report.scan.elapsedMs = round(performance.now() - startedAt);
  return report;
}

export interface PerfOptions {
  sessions: number;
  batchesPerSession: number;
  payloadBytes: number;
  concurrency: number;
}

function percentile(sorted: readonly number[], value: number): number {
  const index = Math.min(sorted.length - 1, Math.ceil(sorted.length * value) - 1);
  return sorted[Math.max(0, index)] ?? 0;
}






export function perfScratchDataRoot(scratchRoot: string, layout: StoreLayout): string {
  return layout === 'v3' ? path.join(scratchRoot, 'v3') : scratchRoot;
}


export function perfSessionCopyPath(dataRoot: string, layout: StoreLayout, shard: string, id: string): string {
  return layout === 'v3'
    ? path.join(dataRoot, 'runtime-sidecar', 'sessions', shard, id)
    : path.join(dataRoot, 'runtime-sidecar', 'jsonl', 'sessions', shard, id);
}






export async function measureOpenSurface(
  directory: string,
  sessionId: string | null,
  bytes: number,
): Promise<OpenSurfacePerf> {
  const surface: OpenSurfacePerf = {
    sessionId,
    bytes,
    metaBytes: 0,
    logIndexHeaderBytes: 0,
    indexHeaderBytes: 0,
    missing: [],
    ms: null,
    error: null,
  };
  const startedAt = performance.now();
  try {
    try {
      surface.metaBytes = (await readFile(path.join(directory, 'meta.json'))).byteLength;
    } catch (error) {
      surface.missing.push('meta.json');
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') surface.error = message(error);
    }
    const logDir = path.join(directory, V3_LOG_DIR);
    let names: string[] = [];
    try {
      names = await readdir(logDir);
    } catch {
      surface.missing.push('log/');
    }
    const segments = names
      .filter(name => /^\d{6}\.idx(?:\.next)?$/.test(name))
      .sort((left, right) => left.localeCompare(right));
    for (const name of segments) {
      const header = await readPrefix(path.join(logDir, name), BLOCK_INDEX_HEADER_BYTES);
      if (header === null) {
        surface.missing.push(`log/${name}`);
        continue;
      }
      surface.logIndexHeaderBytes += header.byteLength;
    }
    if (segments.length === 0) surface.missing.push('log/*.idx');
    const indexHeader = await readPrefix(path.join(directory, 'index.bin'), REVISION_INDEX_HEADER_BYTES);
    if (indexHeader === null) surface.missing.push('index.bin');
    else surface.indexHeaderBytes = indexHeader.byteLength;
  } finally {
    surface.ms = round(performance.now() - startedAt);
  }
  return surface;
}










async function runPerf(
  options: PerfOptions,
  largest: SessionStat | undefined,
  sessionsDir: string,
  layout: StoreLayout,
  warn: (notice: string) => void,
): Promise<PerfResult> {
  const result: PerfResult = {
    layout,
    appendStream: {
      ...options,
      operations: 0,
      p50Ms: null,
      p95Ms: null,
      p99Ms: null,
      maxMs: null,
    },
    coldOpen: layout === 'v2'
      ? { sessionId: largest?.id ?? null, bytes: largest?.bytes ?? 0, ms: null, error: null }
      : null,
    openSurface: null,
    supervisorStartMs: null,
    scratch: 'os.tmpdir',
    errors: [],
    archiveNote: layout === 'v3'
      ? 'v3: coldOpen is not measured; openSurfaceMs reads meta.json + log/*.idx headers + index.bin header only. append_stream runs against a scratch v3 root.'
      : 'v2: coldOpen is one sidecar snapshot of the copied session; append_stream runs against a scratch v2 root.',
  };
  let scratch: string | undefined;
  let stopSupervisor: (() => Promise<void>) | undefined;
  let closeClient: (() => void) | undefined;
  try {
    const scratchRoot = await mkdtemp(path.join(tmpdir(), 'synax-storage-perf-'));
    scratch = scratchRoot;
    const supervisorRoot = perfScratchDataRoot(scratchRoot, layout);
    if (largest) {
      const destination = perfSessionCopyPath(supervisorRoot, layout, largest.shard, largest.id);
      await mkdir(path.dirname(destination), { recursive: true });
      
      await cp(path.join(sessionsDir, largest.shard, largest.id), destination, { recursive: true, force: true, dereference: false });
      if (layout === 'v3') {
        result.openSurface = await measureOpenSurface(destination, largest.id, largest.bytes);
      }
    }
    const { RustRuntimeSupervisor } = await import('../services/local-node/infrastructure/runtime/rust-sidecar.js');
    const { RuntimeSidecarClient } = await import('../services/local-node/modules/agent-runtime/sidecar/sidecar-client.js');
    const supervisor = new RustRuntimeSupervisor({ dataRoot: supervisorRoot });
    stopSupervisor = () => supervisor.stop();
    const startAt = performance.now();
    await supervisor.start();
    result.supervisorStartMs = round(performance.now() - startAt);
    const sidecar = new RuntimeSidecarClient({
      socketPath: supervisor.socketPath,
      token: supervisor.token,
      requestTimeoutMs: 30_000,
      retryTimeoutMs: 60_000,
    });
    closeClient = () => sidecar.close();
    if (largest && layout === 'v2' && result.coldOpen) {
      const openAt = performance.now();
      try {
        await sidecar.snapshot(largest.id);
        result.coldOpen.ms = round(performance.now() - openAt);
      } catch (error) {
        result.coldOpen.error = message(error);
      }
    }

    const encoder = new TextEncoder();
    const delta = 'x'.repeat(options.payloadBytes);
    const latencies: number[] = [];
    const measure = async <T>(operation: () => Promise<T>): Promise<T> => {
      const at = performance.now();
      const value = await operation();
      latencies.push(performance.now() - at);
      return value;
    };
    const runSession = async (index: number): Promise<void> => {
      const sessionId = `storage-report-bench-${index}`;
      const runId = `storage-report-run-${index}`;
      await sidecar.seedUi(sessionId, encoder.encode(JSON.stringify({ id: sessionId, projectId: 'benchmark', status: 'queued', updatedAt: new Date().toISOString() })));
      await measure(() => sidecar.admitRun({ sessionId, requestId: `storage-report-admit-${index}`, bodyHash: `body-${index}`, runId, epoch: 1, revision: 0 }));
      const admitted = await sidecar.snapshot(sessionId);
      await measure(() => sidecar.activateRun({
        sessionId,
        requestId: `storage-report-activate-${index}`,
        epoch: admitted.epoch,
        revision: admitted.revision,
        run: { id: runId, sessionId, status: 'queued', startedAt: new Date().toISOString(), completedAt: null, metadata: {} },
      }));
      for (let batch = 1; batch <= options.batchesPerSession; batch += 1) {
        const state = { status: 'running', activeRunId: runId, pendingResumeToken: null, blockedReason: null, updatedAt: new Date().toISOString() };
        const events = batch === 1
          ? [{ kind: 'step_started', payload: encoder.encode(JSON.stringify({ schema: 1, chunk: { type: 'step_started', sessionId, runId, step: { id: 'storage-report-step', sessionId, runId, index: 1 } }, state })) }]
          : [{ kind: 'message_delta', payload: encoder.encode(JSON.stringify({ schema: 1, chunk: { type: 'message_delta', sessionId, runId, stepId: 'storage-report-step', delta }, state })) }];
        await measure(() => sidecar.appendStream({
          sessionId,
          runId,
          producerId: `storage-report-producer-${index}`,
          producerSequence: batch,
          epoch: 1,
          revision: admitted.revision,
          durability: 'group_commit',
          events,
        }));
      }
      const fence = await sidecar.snapshot(sessionId);
      await measure(() => sidecar.finishRun({
        sessionId,
        requestId: `storage-report-finish-${index}`,
        runId,
        status: 'completed',
        epoch: fence.epoch,
        revision: fence.revision,
        run: { id: runId, sessionId, status: 'completed', completedAt: new Date().toISOString(), metadata: {} },
      }));
    };
    let next = 0;
    await Promise.all(Array.from({ length: Math.min(options.concurrency, options.sessions) }, async () => {
      for (;;) {
        const index = next;
        next += 1;
        if (index >= options.sessions) return;
        await runSession(index);
      }
    }));
    const sorted = [...latencies].sort((left, right) => left - right);
    result.appendStream.operations = sorted.length;
    if (sorted.length > 0) {
      result.appendStream.p50Ms = round(percentile(sorted, 0.5));
      result.appendStream.p95Ms = round(percentile(sorted, 0.95));
      result.appendStream.p99Ms = round(percentile(sorted, 0.99));
      result.appendStream.maxMs = round(sorted[sorted.length - 1] ?? 0);
    }
  } catch (error) {
    result.errors.push(message(error));
    warn(`--perf unavailable: ${message(error)}`);
  } finally {
    try {
      closeClient?.();
    } catch (error) {
      result.errors.push(`client close failed: ${message(error)}`);
    }
    try {
      await stopSupervisor?.();
    } catch (error) {
      result.errors.push(`supervisor stop failed: ${message(error)}`);
    }
    if (scratch) {
      try {
        await rm(scratch, { recursive: true, force: true });
      } catch (error) {
        result.errors.push(`scratch cleanup failed: ${message(error)}`);
      }
    }
  }
  return result;
}





export function formatSummary(report: StorageReport): string {
  const lines: string[] = [];
  lines.push(`sessions dir   ${report.root.sessionsDir}${report.root.exists ? '' : ' (missing)'}`);
  lines.push(`layout         ${report.layout === 'v3' ? 'v3 (sessions/<shard>/<id>: meta.json, log/, index.bin, *.ckpt)' : 'v2 (jsonl/sessions segments)'}`);
  lines.push(`totals         ${formatCount(report.totals.sessions)} sessions · ${formatCount(report.totals.files)} files · ${formatBytes(report.totals.bytes)} · ${formatCount(report.totals.frames)} frames · ${report.scan.elapsedMs} ms`);
  lines.push(`du-comparable  ${formatBytes(report.totals.allocatedBytes)} in ${ALLOCATION_BLOCK}-byte blocks (per-file rounding, directory blocks excluded)`);
  lines.push('');
  const width = Math.max(...report.families.map(family => family.family.length), 10);
  lines.push(`${'family'.padEnd(width)}  ${'bytes'.padStart(10)}  ${'share'.padStart(6)}  ${'files'.padStart(7)}  ${'frames'.padStart(12)}`);
  for (const family of report.families) {
    const share = report.totals.bytes > 0 ? family.bytes / report.totals.bytes : 0;
    lines.push(`${family.family.padEnd(width)}  ${formatBytes(family.bytes).padStart(10)}  ${formatPercent(share).padStart(6)}  ${formatCount(family.files).padStart(7)}  ${formatCount(family.frames).padStart(12)}`);
  }
  const segmentExtras = report.families.find(family => family.family === 'events-v2/other');
  if (segmentExtras && segmentExtras.bytes > 0) {
    lines.push(`segment extras ${formatBytes(segmentExtras.bytes)} beside evts/ctls/clse: ${formatBytes(report.frames.plainSegmentBytes)} of plain segment logs fed the tag histogram`);
  }
  lines.push('');
  if (report.layout === 'v3') {
    const v3 = report.v3;
    if (v3) {
      lines.push(`v3 checkpoints runtime ${formatCount(v3.checkpoints.runtime)}/${formatCount(v3.sessions)} · history ${formatCount(v3.checkpoints.history)}/${formatCount(v3.sessions)} · both ${formatCount(v3.checkpoints.both)} · missing ${formatCount(v3.checkpoints.missing)}`);
      lines.push(`v3 list rows   ${formatCount(v3.rows.present)} present · ${formatCount(v3.rows.missing)} missing (meta.json row)`);
      lines.push(`v3 log volume  ${formatBytes(v3.logicalBytes)} logical in ${formatCount(v3.blocks)} blocks · ${formatCount(v3.framesKnown)} sessions with index.bin${v3.framesUnknown > 0 ? ` · ${formatCount(v3.framesUnknown)} without` : ''}`);
    }
    lines.push('v3 frames      counted from index.bin revision pointers (one per frame); blocks are not decoded');
    lines.push('');
    lines.push(`top sessions   ${report.sessions.top.length} of ${formatCount(report.sessions.count)} · ${formatPercent(report.sessions.topShare)} of all bytes`);
    for (const session of report.sessions.top) {
      const detail = session.v3;
      const checkpoints = detail === undefined
        ? 'n/a'
        : detail.runtimeCheckpoint && detail.historyCheckpoint
          ? 'both'
          : detail.runtimeCheckpoint
            ? 'runtime'
            : detail.historyCheckpoint
              ? 'history'
              : 'none';
      const logical = detail?.logicalBytes === null || detail?.logicalBytes === undefined ? 'n/a' : formatBytes(detail.logicalBytes);
      lines.push(`  ${session.id.padEnd(34)} ${formatBytes(session.bytes).padStart(10)}  ${formatPercent(session.share).padStart(6)}  ${formatCount(session.frames).padStart(9)} frames  ${String(detail?.blocks ?? 'n/a').padStart(5)} blocks  ${logical.padStart(10)}  ckpt ${checkpoints.padEnd(17)} row ${detail?.hasRow ? 'yes' : 'no'}`);
    }
  } else {
    const tags = Object.entries(report.frames.byTag);
    if (tags.length === 0) {
      lines.push('frames by tag  (none)');
    } else {
      lines.push(`frames by tag  ${formatCount(report.frames.total)} total`);
      for (const [tag, count] of tags) lines.push(`  ${tag.padEnd(18)} ${formatCount(count).padStart(12)}`);
    }
    const kinds = Object.entries(report.frames.events.byKind);
    if (kinds.length > 0) {
      lines.push(`event kinds    ${formatCount(report.frames.events.total)} event frames`);
      for (const [kind, count] of kinds) lines.push(`  ${kind.padEnd(18)} ${formatCount(count).padStart(12)}`);
    }
    const objectKinds = Object.entries(report.frames.historyObjects.byKind);
    if (objectKinds.length > 0) {
      lines.push(`history kinds  ${formatCount(report.frames.historyObjects.total)} history objects`);
      for (const [kind, count] of objectKinds) lines.push(`  ${kind.padEnd(18)} ${formatCount(count).padStart(12)}`);
    }
    if (report.frames.tornFiles > 0 || report.frames.unparsedFrames > 0) {
      lines.push(`frame tails    ${formatCount(report.frames.tornFiles)} files with an uncommitted tail (${formatBytes(report.frames.tornBytes)}), ${formatCount(report.frames.unparsedFrames)} untagged frames`);
    }
    lines.push('');
    lines.push(`top sessions   ${report.sessions.top.length} of ${formatCount(report.sessions.count)} · ${formatPercent(report.sessions.topShare)} of all bytes`);
    for (const session of report.sessions.top) {
      lines.push(`  ${session.id.padEnd(34)} ${formatBytes(session.bytes).padStart(10)}  ${formatPercent(session.share).padStart(6)}  ${formatCount(session.frames).padStart(12)} frames`);
    }
  }
  if (report.perf) {
    const perf = report.perf;
    const bench = perf.appendStream;
    lines.push('');
    lines.push(`perf (os.tmpdir scratch, ${perf.layout} layout; the counted store was read, not started against)`);
    lines.push(`  archive scope    ${perf.archiveNote}`);
    lines.push(`  supervisor start ${perf.supervisorStartMs === null ? 'n/a' : `${formatCount(perf.supervisorStartMs)} ms`}`);
    if (perf.coldOpen) {
      lines.push(`  cold open        ${perf.coldOpen.ms === null ? `n/a${perf.coldOpen.error === null ? '' : ` (${perf.coldOpen.error})`}` : `${formatCount(perf.coldOpen.ms)} ms`}  ${perf.coldOpen.sessionId ?? '(no session)'} ${formatBytes(perf.coldOpen.bytes)}`);
    } else {
      lines.push('  cold open        not measured on v3 (block decode is Rust-side, not a Node measurement)');
    }
    if (perf.openSurface) {
      const surface = perf.openSurface;
      const status = surface.ms === null ? `n/a${surface.error === null ? '' : ` (${surface.error})`}` : `${formatCount(surface.ms)} ms`;
      lines.push(`  open surface     ${status}  ${surface.sessionId ?? '(no session)'} ${formatBytes(surface.bytes)} · meta ${formatBytes(surface.metaBytes)} · log/*.idx headers ${formatBytes(surface.logIndexHeaderBytes)} · index.bin header ${formatBytes(surface.indexHeaderBytes)}${surface.missing.length === 0 ? '' : ` · missing ${surface.missing.join(', ')}`}`);
      lines.push('                   (meta.json + log/*.idx header + index.bin header; no block decoded, not a cold-open p95)');
    }
    if (bench.operations > 0) {
      lines.push(`  append_stream    ${formatCount(bench.operations)} ops · p50 ${bench.p50Ms} ms · p95 ${bench.p95Ms} ms · p99 ${bench.p99Ms} ms · max ${bench.maxMs} ms`);
    } else {
      lines.push('  append_stream    not measured (no operation completed)');
    }
    lines.push(`                   ${bench.sessions} sessions × ${bench.batchesPerSession} batches × ${formatCount(bench.payloadBytes)} B, concurrency ${bench.concurrency}`);
    for (const error of perf.errors) lines.push(`  error            ${error}`);
  }
  if (report.warnings.length > 0) {
    lines.push('');
    lines.push(`warnings       ${report.warnings.length}`);
    for (const warning of report.warnings) lines.push(`  ${warning}`);
  }
  return lines.join('\n');
}

interface CliArgs {
  root?: string;
  out?: string;
  top: number;
  perf: boolean;
  jsonOnly: boolean;
  help: boolean;
  perfOptions: PerfOptions;
}

function benchmarkDefault(key: string, fallback: number): number {
  const raw = process.env[key];
  const parsed = Number(raw);
  return raw !== undefined && Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}


function parseArgs(argv: readonly string[]): CliArgs {
  const args: CliArgs = {
    top: 20,
    perf: false,
    jsonOnly: false,
    help: false,
    perfOptions: {
      sessions: benchmarkDefault('SYNAX_RUNTIME_BENCH_SESSIONS', 100),
      batchesPerSession: benchmarkDefault('SYNAX_RUNTIME_BENCH_BATCHES', 32),
      payloadBytes: benchmarkDefault('SYNAX_RUNTIME_BENCH_PAYLOAD_BYTES', 4096),
      concurrency: benchmarkDefault('SYNAX_RUNTIME_BENCH_CONCURRENCY', 64),
    },
  };
  const help = () => { args.help = true; };
  readStorageFlags(argv, {
    '--root': ({ value }) => { args.root = value(); },
    '--out': ({ value }) => { args.out = value(); },
    '--top': ({ flag, value }) => { args.top = positiveInteger(value(), flag); },
    '--perf': () => { args.perf = true; },
    '--json-only': () => { args.jsonOnly = true; },
    '--bench-sessions': ({ flag, value }) => { args.perfOptions.sessions = positiveInteger(value(), flag); },
    '--bench-batches': ({ flag, value }) => { args.perfOptions.batchesPerSession = positiveInteger(value(), flag); },
    '--bench-payload-bytes': ({ flag, value }) => { args.perfOptions.payloadBytes = positiveInteger(value(), flag); },
    '--bench-concurrency': ({ flag, value }) => { args.perfOptions.concurrency = positiveInteger(value(), flag); },
    '--help': help,
    '-h': help,
  });
  return args;
}

export function usage(): string {
  return [
    'Usage: node --import tsx/esm scripts/session-storage-report.ts [options]',
    '',
    'Read-only accounting of a DATA_ROOT session store. The layout is detected:',
    'v3 uses runtime-sidecar/sessions/<shard>/<id> and is measured from file',
    'headers (block index and revision table); v2 uses runtime-sidecar/jsonl/sessions.',
    '',
    '  --root <path>              data root (default: DATA_ROOT, ~/.synax/v3)',
    '  --out <path>               write the JSON report to a file outside the store',
    '  --top <n>                  sessions in the report (default 20)',
    '  --perf                     also record append_stream p50/p99. v2 also',
    '                             times one cold open; v3 records openSurfaceMs',
    '                             (meta.json + log/*.idx headers + index.bin header)',
    '                             because Node does not decode zstd blocks',
    '  --bench-sessions <n>       perf sessions (SYNAX_RUNTIME_BENCH_SESSIONS, default 100)',
    '  --bench-batches <n>        batches per session (SYNAX_RUNTIME_BENCH_BATCHES, default 32)',
    '  --bench-payload-bytes <n>  delta size (SYNAX_RUNTIME_BENCH_PAYLOAD_BYTES, default 4096)',
    '  --bench-concurrency <n>    concurrent sessions (SYNAX_RUNTIME_BENCH_CONCURRENCY, default 64)',
    '  --json-only                print the JSON report without the summary',
    '  --help                     this text',
  ].join('\n');
}


export function assertOutOutsideStore(outPath: string, sessionsDir: string): string {
  const resolved = path.resolve(outPath);
  const relative = path.relative(sessionsDir, resolved);
  if (relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative))) {
    throw new Error(`Refusing to write inside the counted store: ${resolved}. Choose --out outside ${sessionsDir}.`);
  }
  return resolved;
}

export async function main(argv: readonly string[] = process.argv.slice(2)): Promise<StorageReport | undefined> {
  const args = parseArgs(argv);
  if (args.help) {
    process.stdout.write(`${usage()}\n`);
    return undefined;
  }
  const report = await scanStore({ dataRoot: args.root, top: args.top });
  if (args.perf) {
    report.perf = await runPerf(args.perfOptions, report.sessions.top[0], report.root.sessionsDir, report.layout, warning => report.warnings.push(warning));
  }
  const json = `${JSON.stringify(report, null, 2)}\n`;
  if (args.out) {
    const destination = assertOutOutsideStore(args.out, report.root.sessionsDir);
    await mkdir(path.dirname(destination), { recursive: true });
    await writeFile(destination, json, 'utf8');
  } else {
    process.stdout.write(json);
  }
  if (!args.jsonOnly) process.stdout.write(`\n${formatSummary(report)}\n`);
  return report;
}

const entry = process.argv[1] ? path.resolve(process.argv[1]) : '';
if (entry.length > 0 && fileURLToPath(import.meta.url) === entry) {
  main().catch(error => {
    process.stderr.write(`session-storage-report failed: ${message(error)}\n`);
    process.exitCode = 1;
  });
}
