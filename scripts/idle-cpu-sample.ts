































import { readStorageFlags } from './storage-diagnostic-cli.js';
import { formatBytes } from './storage-report-format.js';
import { execFile } from 'node:child_process';
import { lstat, mkdir, open, readdir, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { resolveDataRoot } from '../services/local-node/infrastructure/runtime/data-root.js';

const execFileAsync = promisify(execFile);

const DEFAULT_DURATION_SECONDS = 10 * 60;
const DEFAULT_INTERVAL_SECONDS = 10;

const DEFAULT_WARMUP_SECONDS = 10;

export type MemorySource = 'footprint' | 'ps-rss';

export type SampleMode = 'data-root' | 'pid';

export interface ProcessUsage {
  cpuPercent: number;
  rssBytes: number;
  
  footprintBytes?: number;
  footprintSource?: MemorySource;
}

export interface CpuSample {
  at: string;
  elapsedMs: number;
  cpuPercent: number;
  rssBytes: number;
  footprintBytes: number;
  memorySource: MemorySource;
}

export interface IdleCpuReport {
  schema: 1;
  generatedAt: string;
  platform: NodeJS.Platform;
  mode: SampleMode;
  
  dataRoot: string | null;
  
  sessions: number | null;
  



  engine: string | null;
  
  engineRoot: string | null;
  
  warmupMs: number;
  pid: number;
  command: string;
  
  footprintCommand: string | null;
  memorySource: MemorySource;
  startedAt: string;
  durationMs: number;
  intervalMs: number;
  samples: CpuSample[];
  summary: {
    sampleCount: number;
    
    windowMs: number;
    cpuAvg: number;
    cpuMin: number;
    cpuPeak: number;
    rssFirstBytes: number;
    rssLastBytes: number;
    rssAvgBytes: number;
    rssPeakBytes: number;
    footprintFirstBytes: number;
    footprintLastBytes: number;
    footprintAvgBytes: number;
    footprintPeakBytes: number;
  };
  
  terminatedEarly: boolean;
  errors: string[];
}

export interface SampleOptions {
  pid: number;
  durationMs: number;
  intervalMs: number;
  
  readProcess?: (pid: number) => Promise<ProcessUsage>;
}


export interface StartedSidecar {
  pid: number;
  stop: () => Promise<void>;
}

export interface DataRootSampleOptions {
  dataRoot: string;
  durationMs: number;
  intervalMs: number;
  warmupMs?: number;
  
  engineTimeoutMs?: number;
  
  startSidecar?: (dataRoot: string) => Promise<StartedSidecar>;
  readProcess?: (pid: number) => Promise<ProcessUsage>;
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function round(value: number): number {
  return Math.round(value * 1000) / 1000;
}

const FOOTPRINT_UNITS: Record<string, number> = {
  B: 1,
  KB: 1024,
  MB: 1024 ** 2,
  GB: 1024 ** 3,
  TB: 1024 ** 4,
};


export function parseFootprintOutput(stdout: string): number | null {
  const match = /phys_footprint:\s*([\d.]+)\s*(B|KB|MB|GB|TB)\b/i.exec(stdout);
  if (match === null) return null;
  const amount = Number(match[1]);
  const unit = FOOTPRINT_UNITS[(match[2] ?? 'B').toUpperCase()] ?? 1;
  const bytes = Math.round(amount * unit);
  return Number.isFinite(bytes) && bytes >= 0 ? bytes : null;
}

async function readPs(pid: number): Promise<{ cpuPercent: number; rssBytes: number }> {
  let stdout: string;
  try {
    
    ({ stdout } = await execFileAsync('ps', ['-o', 'pcpu=,rss=', '-p', String(pid)]));
  } catch (error) {
    throw new Error(`ps -o pcpu=,rss= -p ${pid} failed: ${message(error)}`);
  }
  const fields = stdout.trim().split(/\s+/);
  const cpuPercent = Number(fields[0]);
  const rssKib = Number(fields[1]);
  if (!Number.isFinite(cpuPercent) || !Number.isFinite(rssKib)) {
    throw new Error(`unexpected ps output for pid ${pid}: "${stdout.trim()}"`);
  }
  return { cpuPercent, rssBytes: rssKib * 1024 };
}


export async function readProcessUsage(pid: number): Promise<ProcessUsage> {
  const ps = await readPs(pid);
  if (process.platform === 'darwin') {
    try {
      const { stdout } = await execFileAsync('footprint', ['-p', String(pid)]);
      const footprint = parseFootprintOutput(stdout);
      if (footprint !== null) {
        return { ...ps, footprintBytes: footprint, footprintSource: 'footprint' };
      }
    } catch {
    }
  }
  return { ...ps, footprintBytes: ps.rssBytes, footprintSource: 'ps-rss' };
}

function summaryOf(samples: readonly CpuSample[], windowMs: number): IdleCpuReport['summary'] {
  if (samples.length === 0) {
    return {
      sampleCount: 0,
      windowMs,
      cpuAvg: 0,
      cpuMin: 0,
      cpuPeak: 0,
      rssFirstBytes: 0,
      rssLastBytes: 0,
      rssAvgBytes: 0,
      rssPeakBytes: 0,
      footprintFirstBytes: 0,
      footprintLastBytes: 0,
      footprintAvgBytes: 0,
      footprintPeakBytes: 0,
    };
  }
  const cpu = samples.map(sample => sample.cpuPercent);
  const rss = samples.map(sample => sample.rssBytes);
  const footprint = samples.map(sample => sample.footprintBytes);
  return {
    sampleCount: samples.length,
    windowMs,
    cpuAvg: round(cpu.reduce((sum, value) => sum + value, 0) / cpu.length),
    cpuMin: round(Math.min(...cpu)),
    cpuPeak: round(Math.max(...cpu)),
    rssFirstBytes: rss[0] ?? 0,
    rssLastBytes: rss[rss.length - 1] ?? 0,
    rssAvgBytes: Math.round(rss.reduce((sum, value) => sum + value, 0) / rss.length),
    rssPeakBytes: Math.max(...rss),
    footprintFirstBytes: footprint[0] ?? 0,
    footprintLastBytes: footprint[footprint.length - 1] ?? 0,
    footprintAvgBytes: Math.round(footprint.reduce((sum, value) => sum + value, 0) / footprint.length),
    footprintPeakBytes: Math.max(...footprint),
  };
}

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}


export async function sampleIdleCpu(options: SampleOptions): Promise<IdleCpuReport> {
  const readProcess = options.readProcess ?? readProcessUsage;
  const startedAt = new Date();
  const start = performance.now();
  const samples: CpuSample[] = [];
  const errors: string[] = [];
  let terminatedEarly = false;
  let lastElapsed = 0;
  for (;;) {
    const elapsed = performance.now() - start;
    try {
      const usage = await readProcess(options.pid);
      samples.push({
        at: new Date().toISOString(),
        elapsedMs: Math.round(elapsed),
        cpuPercent: round(usage.cpuPercent),
        rssBytes: usage.rssBytes,
        footprintBytes: usage.footprintBytes ?? usage.rssBytes,
        memorySource: usage.footprintSource ?? 'ps-rss',
      });
      lastElapsed = elapsed;
    } catch (error) {
      terminatedEarly = true;
      errors.push(message(error));
      break;
    }
    if (elapsed >= options.durationMs) break;
    const remaining = options.durationMs - elapsed;
    await sleep(Math.min(options.intervalMs, Math.max(1, remaining)));
  }
  const memorySource = samples[0]?.memorySource ?? 'ps-rss';
  return {
    schema: 1,
    generatedAt: new Date().toISOString(),
    platform: process.platform,
    mode: 'pid',
    dataRoot: null,
    sessions: null,
    engine: null,
    engineRoot: null,
    warmupMs: 0,
    pid: options.pid,
    command: `ps -o pcpu=,rss= -p ${options.pid}`,
    footprintCommand: memorySource === 'footprint' ? `footprint -p ${options.pid}` : null,
    memorySource,
    startedAt: startedAt.toISOString(),
    durationMs: options.durationMs,
    intervalMs: options.intervalMs,
    samples,
    summary: summaryOf(samples, Math.round(lastElapsed)),
    terminatedEarly,
    errors,
  };
}


function isInside(parent: string, child: string): boolean {
  const relative = path.relative(parent, child);
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}










export async function assertSamplingRoot(
  dataRoot: string,
  env: NodeJS.ProcessEnv = process.env,
): Promise<{ dataRoot: string; sessions: number }> {
  const resolved = path.resolve(dataRoot);
  const live = [
    path.join(os.homedir(), '.synax'),
    path.resolve(resolveDataRoot(env)),
  ];
  for (const root of live) {
    if (isInside(root, resolved)) {
      throw new Error(
        `Refusing to start a sidecar on ${resolved}: it is (or is inside) the live data root ${root}. `
        + 'Copy the root first (cp -cR) and sample the copy (cutover §4.4).',
      );
    }
  }
  const sessionsDir = path.join(resolved, 'runtime-sidecar', 'sessions');
  let isDirectory = false;
  try {
    isDirectory = (await lstat(sessionsDir)).isDirectory();
  } catch {
    isDirectory = false;
  }
  if (!isDirectory) {
    throw new Error(`${resolved} has no runtime-sidecar/sessions; point --data-root at a filled v3 copy.`);
  }
  if (path.basename(resolved) !== 'v3') {
    throw new Error(
      `${resolved} must be named v3: the sidecar only serves the v3 engine when the data root's `
      + `last path segment is "v3" (V3Layout::from_store_root); otherwise it runs the jsonl engine and the `
      + 'sample says nothing about v3. Copy the root to a directory named v3 and sample that.',
    );
  }
  
  const { scanV3Sessions } = await import('./session-storage-report.js');
  const scan = await scanV3Sessions(sessionsDir);
  if (scan.sessions.length === 0) {
    throw new Error(`${resolved} holds no sessions; an empty root would sample a sidecar with nothing to load.`);
  }
  return { dataRoot: resolved, sessions: scan.sessions.length };
}


export interface RuntimeLogMark {
  file: string;
  size: number;
}

export interface EngineObservation {
  
  engine: string;
  
  root: string | null;
  
  logFile: string;
}

const RUNTIME_LOG_FILE = /^runtime\..*\.jsonl$/;
const ENGINE_EVENT_TIMEOUT_MS = 5_000;






export async function markRuntimeLogs(dataRoot: string): Promise<RuntimeLogMark[]> {
  const directory = path.join(dataRoot, 'logs');
  let entries;
  try {
    entries = await readdir(directory, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw new Error(`cannot list ${directory}: ${message(error)}`);
  }
  const marks: RuntimeLogMark[] = [];
  for (const entry of entries) {
    if (!entry.isFile() || !RUNTIME_LOG_FILE.test(entry.name)) continue;
    const file = path.join(directory, entry.name);
    try {
      marks.push({ file, size: (await stat(file)).size });
    } catch {
    }
  }
  return marks;
}


async function readAppended(file: string, offset: number): Promise<string> {
  const info = await stat(file);
  const start = info.size < offset ? 0 : offset;
  if (info.size <= start) return '';
  const handle = await open(file, 'r');
  try {
    const buffer = Buffer.alloc(info.size - start);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, start);
    return buffer.subarray(0, bytesRead).toString('utf8');
  } finally {
    await handle.close();
  }
}


function engineOfLine(line: string): { engine: string; root: string | null } | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    return null;
  }
  if (typeof parsed !== 'object' || parsed === null) return null;
  const record = parsed as Record<string, unknown>;
  
  const fields = typeof record.fields === 'object' && record.fields !== null
    ? record.fields as Record<string, unknown>
    : record;
  if (fields.event !== 'storage.engine' || typeof fields.engine !== 'string') return null;
  return { engine: fields.engine, root: typeof fields.root === 'string' ? fields.root : null };
}


async function findLatestEngine(
  dataRoot: string,
  marks: readonly RuntimeLogMark[],
): Promise<EngineObservation | null> {
  const directory = path.join(dataRoot, 'logs');
  let entries;
  try {
    entries = await readdir(directory, { withFileTypes: true });
  } catch {
    return null;
  }
  const offsets = new Map(marks.map(mark => [mark.file, mark.size]));
  const files = entries
    .filter(entry => entry.isFile() && RUNTIME_LOG_FILE.test(entry.name))
    .map(entry => path.join(directory, entry.name))
    .sort();
  let found: EngineObservation | null = null;
  for (const file of files) {
    let text: string;
    try {
      text = await readAppended(file, offsets.get(file) ?? 0);
    } catch {
      continue;
    }
    for (const line of text.split('\n')) {
      if (line.trim().length === 0) continue;
      const event = engineOfLine(line);
      if (event !== null) found = { ...event, logFile: file };
    }
  }
  return found;
}







export async function readStorageEngine(
  dataRoot: string,
  marks: readonly RuntimeLogMark[],
  timeoutMs: number = ENGINE_EVENT_TIMEOUT_MS,
): Promise<EngineObservation> {
  const deadline = performance.now() + Math.max(0, timeoutMs);
  for (;;) {
    const found = await findLatestEngine(dataRoot, marks);
    if (found !== null) return found;
    if (performance.now() >= deadline) {
      throw new Error(
        `no storage.engine event in ${path.join(dataRoot, 'logs')} after ${Math.round(timeoutMs)} ms; `
        + 'the sidecar logs its engine at start-up with level INFO — make sure the sidecar actually wrote '
        + 'there (SYNAX_RUNTIME_LOG_DIR, and RUST_LOG if the shell sets it).',
      );
    }
    await sleep(100);
  }
}


function assertV3Engine(dataRoot: string, observed: EngineObservation): void {
  if (observed.engine !== 'V3') {
    throw new Error(
      `${dataRoot} started the ${observed.engine} engine, not V3 (${observed.logFile}). `
      + 'Idle numbers from the jsonl engine say nothing about v3; check SYNAX_HISTORY_ENGINE / '
      + 'SYNAX_SESSION_ENGINE, and that the data root is named v3.',
    );
  }
  const expected = path.join(dataRoot, 'runtime-sidecar');
  if (observed.root !== null && path.resolve(observed.root) !== expected) {
    throw new Error(
      `${dataRoot} logged storage.engine root ${observed.root}, expected ${expected}; the sample is not of this copy.`,
    );
  }
}

async function startDataRootSidecar(dataRoot: string): Promise<StartedSidecar> {
  const { RustRuntimeSupervisor } = await import('../services/local-node/infrastructure/runtime/rust-sidecar.js');
  const supervisor = new RustRuntimeSupervisor({
    dataRoot,
    env: {
      
      LOG_LEVEL: 'info',
      
      SYNAX_RUNTIME_LOG_DIR: path.join(dataRoot, 'logs'),
    },
  });
  try {
    await supervisor.start();
  } catch (error) {
    await supervisor.stop().catch(() => undefined);
    throw new Error(`sidecar failed to start on ${dataRoot}: ${message(error)}`);
  }
  const pid = supervisor.process?.pid;
  if (typeof pid !== 'number' || pid <= 0) {
    await supervisor.stop().catch(() => undefined);
    throw new Error(`sidecar reported no pid after starting on ${dataRoot}`);
  }
  return { pid, stop: () => supervisor.stop() };
}


export async function sampleDataRoot(options: DataRootSampleOptions): Promise<IdleCpuReport> {
  process.env.LOG_LEVEL = 'error';
  const root = await assertSamplingRoot(options.dataRoot);
  
  const logMarks = await markRuntimeLogs(root.dataRoot);
  const startSidecar = options.startSidecar ?? startDataRootSidecar;
  const sidecar = await startSidecar(root.dataRoot);
  const warmupMs = Math.max(0, options.warmupMs ?? 0);
  let observed: EngineObservation | null = null;
  let report: IdleCpuReport | undefined;
  let stopError: string | null = null;
  try {
    if (warmupMs > 0) await sleep(warmupMs);
    
    observed = await readStorageEngine(root.dataRoot, logMarks, options.engineTimeoutMs);
    assertV3Engine(root.dataRoot, observed);
    report = await sampleIdleCpu({
      pid: sidecar.pid,
      durationMs: options.durationMs,
      intervalMs: options.intervalMs,
      readProcess: options.readProcess,
    });
  } finally {
    try {
      await sidecar.stop();
    } catch (error) {
      stopError = message(error);
    }
  }
  if (report === undefined) throw new Error(`sampling ${root.dataRoot} produced no report`);
  const result: IdleCpuReport = {
    ...report,
    mode: 'data-root',
    dataRoot: root.dataRoot,
    sessions: root.sessions,
    engine: observed?.engine ?? null,
    engineRoot: observed?.root ?? null,
    warmupMs,
  };
  if (stopError !== null) result.errors.push(`sidecar stop failed: ${stopError}`);
  return result;
}


export function formatIdleSummary(report: IdleCpuReport): string {
  const summary = report.summary;
  const lines: string[] = [];
  if (report.dataRoot !== null) {
    lines.push(`root ${report.dataRoot} · ${report.sessions ?? 0} sessions · engine ${report.engine ?? 'unknown'} · warmup ${(report.warmupMs / 1000).toFixed(1)} s (sidecar started by this script)`);
  }
  lines.push(`pid ${report.pid} · ${summary.sampleCount} samples over ${(summary.windowMs / 1000).toFixed(1)} s (every ${(report.intervalMs / 1000).toFixed(1)} s)`);
  lines.push(`cpu avg ${summary.cpuAvg}% · min ${summary.cpuMin}% · peak ${summary.cpuPeak}%`);
  lines.push(`rss avg ${formatBytes(summary.rssAvgBytes, 'GiB')} · peak ${formatBytes(summary.rssPeakBytes, 'GiB')} · first ${formatBytes(summary.rssFirstBytes, 'GiB')} · last ${formatBytes(summary.rssLastBytes, 'GiB')}`);
  if (report.memorySource === 'footprint') {
    lines.push(`footprint avg ${formatBytes(summary.footprintAvgBytes, 'GiB')} · peak ${formatBytes(summary.footprintPeakBytes, 'GiB')} · first ${formatBytes(summary.footprintFirstBytes, 'GiB')} · last ${formatBytes(summary.footprintLastBytes, 'GiB')} (footprint -p)`);
  } else {
    lines.push(`footprint avg ${formatBytes(summary.footprintAvgBytes, 'GiB')} · peak ${formatBytes(summary.footprintPeakBytes, 'GiB')} (footprint unavailable; ps RSS fallback)`);
  }
  for (const error of report.errors) lines.push(`error ${error}`);
  if (report.terminatedEarly) lines.push('terminated early: the pid disappeared before the window ended');
  if (report.dataRoot === null) {
    lines.push('hint: --data-root starts a sidecar on a copy for you; --pid samples a running one (start the app first, then `pgrep -f synax-runtime-sidecar`)');
  }
  return lines.join('\n');
}

interface CliArgs {
  pid?: number;
  dataRoot?: string;
  warmupMs: number;
  
  warmupGiven: boolean;
  durationMs: number;
  intervalMs: number;
  out?: string;
  jsonOnly: boolean;
  help: boolean;
}

function secondsValue(value: string, flag: string): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0) throw new Error(`${flag} expects positive seconds, received "${value}".`);
  return parsed * 1000;
}

function parseArgs(argv: readonly string[]): CliArgs {
  const args: CliArgs = {
    durationMs: DEFAULT_DURATION_SECONDS * 1000,
    intervalMs: DEFAULT_INTERVAL_SECONDS * 1000,
    warmupMs: DEFAULT_WARMUP_SECONDS * 1000,
    warmupGiven: false,
    jsonOnly: false,
    help: false,
  };
  const help = () => { args.help = true; };
  readStorageFlags(argv, {
    '--pid': ({ raw, value }) => {
      const pid = Number(value());
      if (!Number.isInteger(pid) || pid <= 0) throw new Error(`--pid expects a positive integer, received "${raw}".`);
      args.pid = pid;
    },
    '--data-root': ({ value }) => { args.dataRoot = value(); },
    '--warmup': ({ flag, value }) => {
      args.warmupMs = secondsValue(value(), flag);
      args.warmupGiven = true;
    },
    '--duration': ({ flag, value }) => { args.durationMs = secondsValue(value(), flag); },
    '--interval': ({ flag, value }) => { args.intervalMs = secondsValue(value(), flag); },
    '--out': ({ value }) => { args.out = value(); },
    '--json-only': () => { args.jsonOnly = true; },
    '--help': help,
    '-h': help,
  });
  return args;
}

export function usage(): string {
  return [
    'Usage: node --import tsx/esm scripts/idle-cpu-sample.ts (--data-root <copy> | --pid <pid>) [options]',
    '',
    'Idle CPU and footprint (cutover §10.3, completion §2). On macOS the memory',
    'number is the physical footprint from `footprint -p <pid>`; if that tool is',
    'absent the sample falls back to `ps` RSS and the output says so.',
    '',
    '  --data-root <path>  start a sidecar on a copy of a v3 data root, sample the',
    '                      idle process, then stop it (the live ~/.synax root is',
    '                      refused; copy it first, cutover §4.4). The path has to',
    '                      end in v3, and the sidecar must log engine V3, or the',
    '                      sample fails: a copy on the jsonl engine is not v3 evidence',
    '  --pid <pid>         sample a process that is already running instead',
    '  --warmup <s>        --data-root only: skip start-up work before the first',
    '                      sample (default 10)',
    '  --duration <s>      sampling window in seconds (default 600)',
    '  --interval <s>      seconds between samples (default 10)',
    '  --out <path>        write the JSON report to a file outside the sampled root',
    '  --json-only         print the JSON report without the summary line',
    '  --help              this text',
  ].join('\n');
}


export function exitCodeFor(report: IdleCpuReport): number {
  return report.terminatedEarly || report.samples.length === 0 ? 1 : 0;
}

export async function main(argv: readonly string[] = process.argv.slice(2)): Promise<IdleCpuReport | undefined> {
  const args = parseArgs(argv);
  if (args.help) {
    process.stdout.write(`${usage()}\n`);
    return undefined;
  }
  if (args.pid !== undefined && args.dataRoot !== undefined) {
    throw new Error('pass either --pid or --data-root, not both. Use --help.');
  }
  if (args.pid === undefined && args.dataRoot === undefined) {
    throw new Error('--data-root or --pid is required. Use --help.');
  }
  if (args.pid !== undefined && args.warmupGiven) {
    throw new Error('--warmup only applies when this script starts the sidecar; use it with --data-root.');
  }
  if (process.platform !== 'darwin' && process.platform !== 'linux') {
    throw new Error(`unsupported platform "${process.platform}": ps -o pcpu=,rss= is only used on macOS and Linux.`);
  }
  
  if (args.dataRoot !== undefined) process.env.LOG_LEVEL = 'error';
  let destination: string | null = null;
  if (args.out !== undefined) {
    if (args.dataRoot === undefined) {
      destination = path.resolve(args.out);
    } else {
      
      const { assertOutOutsideStore } = await import('./session-storage-report.js');
      destination = assertOutOutsideStore(args.out, path.resolve(args.dataRoot));
    }
  }
  const report = args.pid !== undefined
    ? await sampleIdleCpu({ pid: args.pid, durationMs: args.durationMs, intervalMs: args.intervalMs })
    : await sampleDataRoot({
      dataRoot: args.dataRoot as string,
      durationMs: args.durationMs,
      intervalMs: args.intervalMs,
      warmupMs: args.warmupMs,
    });
  const json = `${JSON.stringify(report, null, 2)}\n`;
  if (destination !== null) {
    await mkdir(path.dirname(destination), { recursive: true });
    await writeFile(destination, json, 'utf8');
  } else {
    process.stdout.write(json);
  }
  if (!args.jsonOnly) process.stdout.write(`\n${formatIdleSummary(report)}\n`);
  process.exitCode = exitCodeFor(report);
  return report;
}

const entry = process.argv[1] ? path.resolve(process.argv[1]) : '';
if (entry.length > 0 && fileURLToPath(import.meta.url) === entry) {
  main().catch(error => {
    process.stderr.write(`idle-cpu-sample failed: ${message(error)}\n`);
    process.exitCode = 1;
  });
}
