import { spawn, type ChildProcess } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, unlinkSync, lstatSync } from 'node:fs';
import { createServer, type IncomingMessage } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { Readable } from 'node:stream';
import { DATA_ROOT, synaxDeployment, type SynaxDeployment } from './env.js';
import { logger } from './logger.js';
import { createRustLogBridge } from './rust-log-bridge.js';
import { setActiveToolHost } from './tool-host-handle.js';
import { RuntimeSidecarClient } from './ipc/sidecar-client.js';
import { isStorageUpgrading } from '../../modules/agent-runtime/sidecar/storage-upgrade.js';
import { LOCAL_GATEWAY_DEFAULT_TOOL_ENTRIES } from '../../modules/agent-runtime/tool-placement.js';
import {
  createToolExecuteRoutes,
  setToolHostControlToken,
} from '../../modules/agent-runtime/tool-execute-route.js';
import {
  GATEWAY_TOKEN_ENV,
  GATEWAY_TOOLS_ENV,
  GATEWAY_URL_ENV,
  TOOL_HOST_TOKEN_ENV,
  parseGatewayTools,
  startToolHost,
  toolHostEnvironment,
  type ToolHostHandle,
} from '../../../tool-host/index.js';

const READY_PREFIX = 'SYNAX_RUNTIME_READY:';
export type RustRuntimeStatus = 'starting' | 'ready' | 'backoff' | 'failed' | 'stopped';
export interface RustRuntimeSidecarHandle {
  binaryPath: string;
  socketPath: string;
  token: string;
  port: number;
  providerPort: number;
  process: ChildProcess;
  generation: number;
  status: RustRuntimeStatus;
  
  toolHost?: ToolHostHandle;
  waitUntilReady(): Promise<void>;
  stop(): Promise<void>;
}
export interface RustRuntimeReady {
  type: 'runtime_ready'; protocol: string; port: number; pid: number;
  providerPort: number;
  socket: string | null; capabilities: string[];
}
interface SupervisorOptions {
  binaryPath?: string;
  args?: string[];
  dataRoot?: string;
  env?: NodeJS.ProcessEnv;
  startTimeoutMs?: number;
  stopTimeoutMs?: number;
  restartDelaysMs?: number[];
  probe?: (socketPath: string, token: string) => Promise<void>;
  onRestart?: () => Promise<void>;
}

export function resolveRustRuntimeSidecarBinary(): string {
  if (process.env.SYNAX_RUNTIME_SIDECAR_BIN) return process.env.SYNAX_RUNTIME_SIDECAR_BIN;
  const name = process.platform === 'win32' ? 'synax-runtime-sidecar.exe' : 'synax-runtime-sidecar';
  const candidates = [
    path.resolve(process.cwd(), 'runtime-sidecar', 'target', 'release', name),
    path.resolve(process.cwd(), 'runtime-sidecar', 'target', 'debug', name),
    process.argv[1] ? path.resolve(path.dirname(process.argv[1]), 'workers', name) : '',
  ].filter(Boolean);
  const found = candidates.find(candidate => existsSync(candidate));
  if (!found) throw new Error(`Rust runtime sidecar binary not found. Build it with npm run runtime-sidecar:build. Tried: ${candidates.join(', ')}`);
  return found;
}
const exited = (child: ChildProcess) => child.exitCode !== null || child.signalCode !== null || !child.pid;


export class RustRuntimeSupervisor implements RustRuntimeSidecarHandle {
  readonly binaryPath: string;
  readonly socketPath: string;
  readonly token = randomBytes(32).toString('hex');
  readonly storePath: string;
  
  readonly ticketSecret = randomBytes(32).toString('hex');
  process!: ChildProcess;
  port = 0;
  providerPort = 0;
  

  toolHost?: ToolHostHandle;
  
  gatewayCallback?: GatewayCallbackServer;
  private providerListenPort = 0;
  generation = 0;
  status: RustRuntimeStatus = 'starting';
  private wanted = true;
  private attempt = 0;
  private failures = 0;
  private readyAt = 0;
  private socketIdentity?: { ino: bigint; dev: bigint };
  private retryTimer?: ReturnType<typeof setTimeout>;
  private pending?: Promise<void>;
  private stopping?: Promise<void>;
  private failure?: Error;
  private readonly lifetime = new AbortController();
  private readonly logDrains = new WeakMap<ChildProcess, Promise<void>>();
  private readonly waiters = new Set<{ resolve: () => void; reject: (error: Error) => void }>();
  private readonly startTimeout: number;
  private readonly stopTimeout: number;
  private readonly delays: number[];

  constructor(private readonly options: SupervisorOptions = {}) {
    this.binaryPath = options.binaryPath ?? resolveRustRuntimeSidecarBinary();
    const root = path.resolve(options.dataRoot ?? DATA_ROOT);
    const key = createHash('sha256').update(root).digest('hex').slice(0, 12);
    this.socketPath = process.platform === 'win32'
      ? `\\\\.\\pipe\\synax-runtime-${key}-${process.pid}`
      : path.join(os.tmpdir(), `synax-runtime-${key}-${process.pid}.sock`);
    this.storePath = path.join(root, 'runtime-sidecar', 'jsonl');
    this.startTimeout = options.startTimeoutMs ?? 30_000;
    this.stopTimeout = options.stopTimeoutMs ?? 5_000;
    this.delays = options.restartDelaysMs ?? [100, 500, 1500];
    mkdirSync(path.dirname(this.storePath), { recursive: true });
  }

  start(): Promise<void> {
    if (!this.wanted) return Promise.reject(this.failure ?? new Error('Runtime supervisor stopped.'));
    if (this.pending) return this.status === 'ready' ? Promise.resolve() : this.waitUntilReady();
    this.pending = this.launch().catch(error => {
      this.fail(error instanceof Error ? error : new Error(String(error)));
      throw error;
    });
    return this.pending;
  }

  waitUntilReady(): Promise<void> {
    if (this.status === 'ready' && !exited(this.process)) return Promise.resolve();
    if (this.status === 'failed' || this.status === 'stopped') return Promise.reject(this.failure ?? new Error('Runtime supervisor stopped.'));
    return new Promise((resolve, reject) => this.waiters.add({ resolve, reject }));
  }

  private async launch(): Promise<void> {
    const attempt = ++this.attempt;
    this.status = 'starting';
    const child = spawn(this.binaryPath, this.options.args ?? [], {
      cwd: process.cwd(),
      env: { ...process.env, ...this.options.env,
        SYNAX_RUNTIME_SIDECAR_PORT: '0', SYNAX_RUNTIME_PROVIDER_PORT: String(this.providerListenPort), SYNAX_RUNTIME_SIDECAR_SOCKET: this.socketPath,
        SYNAX_RUNTIME_SIDECAR_TOKEN: this.token, SYNAX_RUNTIME_STORE_PATH: this.storePath,
        SYNAX_RUNTIME_TICKET_SECRET: this.ticketSecret,
        SYNAX_RUNTIME_PARENT_WATCH: '1',
        SYNAX_RUNTIME_LOG_DIR: this.options.env?.SYNAX_RUNTIME_LOG_DIR ?? process.env.SYNAX_RUNTIME_LOG_DIR ?? path.join(path.dirname(path.dirname(this.storePath)), 'logs'),
      },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    this.process = child;
    child.stdin?.on('error', () => {});
    child.on('error', error => logger.error({ error, sidecarPid: child.pid }, '[runtime-sidecar] process error'));
    const logBridge = createRustLogBridge({ sidecarPid: child.pid, generation: this.generation + 1 });
    let stderr = '';
    child.stderr?.on('data', (chunk: Buffer) => {
      stderr = (stderr + chunk.toString()).slice(-8192);
      logBridge.write(chunk);
    });
    child.stderr?.once('end', () => logBridge.end());
    this.logDrains.set(child, new Promise(resolve => child.once('close', () => { logBridge.end(); resolve(); })));
    child.once('exit', (code, signal) => {
      if (this.wanted && attempt === this.attempt && this.status === 'ready') {
        if (Date.now() - this.readyAt >= 60_000) this.failures = 0;
        this.schedule(new Error(`Rust runtime exited (${code ?? signal ?? 'unknown'}).`));
      }
    });
    try {
      const ready = await new Promise<RustRuntimeReady>((resolve, reject) => {
        const lines = createInterface({ input: child.stdout! });
        const cleanup = () => { clearTimeout(timer); lines.close(); child.off('error', onError); child.off('exit', onExit); child.stdout?.resume(); };
        const onError = (error: Error) => { cleanup(); reject(error); };
        const onExit = (code: number | null, signal: NodeJS.Signals | null) => onError(new Error(`Rust runtime exited before READY (${code ?? signal ?? 'unknown'}): ${stderr}`));
        const timer = setTimeout(() => onError(new Error(`Rust runtime startup timed out: ${stderr}`)), this.startTimeout);
        child.once('error', onError); child.once('exit', onExit);
        lines.on('line', line => {
          if (!line.startsWith(READY_PREFIX)) return;
          try {
            const value = JSON.parse(line.slice(READY_PREFIX.length)) as RustRuntimeReady;
            if (value.type !== 'runtime_ready' || value.protocol !== 'synax.runtime.v2' || value.pid !== child.pid ||
                value.socket !== this.socketPath || !Number.isInteger(value.port) || value.port <= 0 || value.port > 65535 ||
                !Number.isInteger(value.providerPort) || value.providerPort <= 0 || value.providerPort > 65535 ||
                !Array.isArray(value.capabilities) || !value.capabilities.includes('append_receipts'))
              throw new Error('Rust runtime returned an incompatible READY payload.');
            cleanup(); resolve(value);
          } catch (error) { onError(error instanceof Error ? error : new Error(String(error))); }
        });
      });
      const probe = this.options.probe ?? (async (socketPath: string, token: string) => {
        const client = new RuntimeSidecarClient({ socketPath, token, requestTimeoutMs: 1000, retryTimeoutMs: 1000 });
        const close = () => client.close();
        this.lifetime.signal.addEventListener('abort', close, { once: true });
        try {
          const response = await client.health();
          if (!response.ok) throw new Error('Rust runtime health probe failed.');
        } catch (error) {
          
          if (!isStorageUpgrading(error)) throw error;
        }
        finally { this.lifetime.signal.removeEventListener('abort', close); client.close(); }
      });
      await new Promise<void>((resolve, reject) => {
        const abort = () => { cleanup(); reject(new Error('Runtime startup was cancelled.')); };
        const cleanup = () => { clearTimeout(timer); this.lifetime.signal.removeEventListener('abort', abort); };
        const timer = setTimeout(() => { cleanup(); reject(new Error('Runtime health probe timed out.')); }, this.startTimeout);
        this.lifetime.signal.addEventListener('abort', abort, { once: true });
        if (this.lifetime.signal.aborted) { abort(); return; }
        void probe(this.socketPath, this.token).then(() => { cleanup(); resolve(); }, error => { cleanup(); reject(error); });
      });
      if (!this.wanted || attempt !== this.attempt || exited(child)) throw new Error('Runtime startup was cancelled.');
      
      if (process.platform !== 'win32') {
        try {
          const stat = lstatSync(this.socketPath, { bigint: true });
          if (stat.isSocket()) this.socketIdentity = { ino: stat.ino, dev: stat.dev };
        } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
      }
      this.port = ready.port; this.providerPort = ready.providerPort; this.providerListenPort = ready.providerPort; this.generation++; this.status = 'ready'; this.readyAt = Date.now();
      Object.assign(process.env, { SYNAX_RUNTIME_SIDECAR_SOCKET: this.socketPath, SYNAX_RUNTIME_SIDECAR_TOKEN: this.token,
        SYNAX_RUNTIME_SIDECAR_PID: String(child.pid),
        SYNAX_RUNTIME_SIDECAR_PORT: String(this.port), SYNAX_RUNTIME_PROVIDER_PORT: String(this.providerPort), SYNAX_RUNTIME_STORE_PATH: this.storePath,
        SYNAX_RUNTIME_TICKET_SECRET: this.ticketSecret });
      if (this.generation > 1) await this.options.onRestart?.();
      for (const waiter of this.waiters) waiter.resolve(); this.waiters.clear();
      logger.info({ binaryPath: this.binaryPath, socketPath: this.socketPath, port: this.port, sidecarPid: child.pid, generation: this.generation, protocol: ready.protocol }, '[runtime-sidecar] started');
    } catch (error) {
      await this.terminate(child);
      throw error;
    }
  }

  private schedule(error: Error): void {
    if (!this.wanted) return;
    this.port = 0; this.providerPort = 0;
    if (process.env.SYNAX_RUNTIME_SIDECAR_TOKEN === this.token) delete process.env.SYNAX_RUNTIME_SIDECAR_PORT;
    if (this.failures >= this.delays.length) { this.fail(error); return; }
    this.status = 'backoff';
    const delay = this.delays[this.failures++];
    logger.warn({ error: error.message, delay, attempt: this.failures }, '[runtime-sidecar] restarting');
    this.retryTimer = setTimeout(() => {
      this.retryTimer = undefined;
      if (!this.wanted) return;
      this.pending = this.launch().catch(error => this.schedule(error instanceof Error ? error : new Error(String(error))));
    }, delay);
  }

  private fail(error: Error): void {
    if (this.status !== 'stopped') logger.error({ error: error.message, generation: this.generation }, '[runtime-sidecar] failed');
    this.failure = error; this.wanted = false; this.lifetime.abort();
    if (this.status !== 'stopped') this.status = 'failed';
    clearTimeout(this.retryTimer); this.retryTimer = undefined;
    for (const waiter of this.waiters) waiter.reject(error); this.waiters.clear();
  }

  private terminate(child: ChildProcess): Promise<void> {
    if (exited(child)) return this.logDrains.get(child) ?? Promise.resolve();
    return new Promise<void>((resolve, reject) => {
      let confirmation: ReturnType<typeof setTimeout> | undefined;
      const cleanup = () => { clearTimeout(force); clearTimeout(confirmation); child.off('exit', done); };
      const done = () => { cleanup(); resolve(); };
      child.once('exit', done);
      const force = setTimeout(() => {
        if (exited(child)) { done(); return; }
        child.kill('SIGKILL');
        confirmation = setTimeout(() => { cleanup(); reject(new Error('Rust runtime shutdown could not be confirmed.')); }, 2000);
      }, this.stopTimeout);
      child.stdin?.end();
      child.kill('SIGINT');
    }).then(() => this.logDrains.get(child));
  }

  stop(): Promise<void> {
    if (this.stopping) return this.stopping;
    this.wanted = false; this.status = 'stopped'; this.lifetime.abort();
    clearTimeout(this.retryTimer); this.retryTimer = undefined;
    for (const waiter of this.waiters) waiter.reject(new Error('Runtime supervisor stopped.')); this.waiters.clear();
    this.stopping = (async () => {
      if (this.process) await this.terminate(this.process);
      await this.pending?.catch(() => {});
      if (process.env.SYNAX_RUNTIME_SIDECAR_TOKEN === this.token) {
        delete process.env.SYNAX_RUNTIME_SIDECAR_TOKEN; delete process.env.SYNAX_RUNTIME_SIDECAR_SOCKET;
        delete process.env.SYNAX_RUNTIME_SIDECAR_PORT; delete process.env.SYNAX_RUNTIME_PROVIDER_PORT; delete process.env.SYNAX_RUNTIME_STORE_PATH;
        delete process.env.SYNAX_RUNTIME_TICKET_SECRET;
        delete process.env.SYNAX_RUNTIME_SIDECAR_PID;
      }
      if (this.socketIdentity) {
        try {
          const current = lstatSync(this.socketPath, { bigint: true });
          if (current.ino === this.socketIdentity.ino && current.dev === this.socketIdentity.dev) unlinkSync(this.socketPath);
        } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
      }
      await this.toolHost?.stop().catch((error: unknown) => {
        logger.warn({ error: error instanceof Error ? error.message : String(error) }, '[runtime-sidecar] tool host stop failed');
      });
      await this.gatewayCallback?.close().catch((error: unknown) => {
        logger.warn({ error: error instanceof Error ? error.message : String(error) }, '[runtime-sidecar] gateway callback stop failed');
      });
    })();
    return this.stopping;
  }
}


export interface GatewayCallbackServer {
  
  readonly origin: string;
  close(): Promise<void>;
}

function readCallbackBody(request: IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.once('end', () => resolve(Buffer.concat(chunks)));
    request.once('error', reject);
  });
}









export function startGatewayCallbackServer(
  handler: (request: Request) => Response | Promise<Response>,
): Promise<GatewayCallbackServer> {
  const server = createServer(async (incoming, outgoing) => {
    outgoing.on('error', () => {});
    const aborted = new AbortController();
    const onAborted = () => aborted.abort(new Error('client disconnected'));
    incoming.once('aborted', onAborted);
    outgoing.once('close', () => { if (!outgoing.writableFinished) onAborted(); });
    try {
      const headers = new Headers();
      for (const [name, value] of Object.entries(incoming.headers)) {
        if (typeof value === 'string') headers.set(name, value);
        else if (Array.isArray(value)) headers.set(name, value.join(', '));
      }
      const body = incoming.method === 'GET' || incoming.method === 'HEAD'
        ? undefined
        : await readCallbackBody(incoming);
      const request = new Request(`http://127.0.0.1${incoming.url ?? '/'}`, {
        method: incoming.method ?? 'GET',
        headers,
        ...(body ? { body: new Uint8Array(body) } : {}),
        signal: aborted.signal,
      });
      const response = await handler(request);
      outgoing.statusCode = response.status;
      response.headers.forEach((value, key) => outgoing.setHeader(key, value));
      if (!response.body || incoming.method === 'HEAD') { outgoing.end(); return; }
      Readable.fromWeb(response.body as unknown as import('node:stream/web').ReadableStream).pipe(outgoing);
    } catch (error) {
      if (aborted.signal.aborted || outgoing.destroyed) return;
      logger.warn({ error: error instanceof Error ? error.message : String(error) }, '[runtime-sidecar] gateway callback failed');
      if (!outgoing.headersSent) outgoing.writeHead(500, { 'content-type': 'application/json' });
      outgoing.end(JSON.stringify({ error: { code: 'CALLBACK_FAILED', message: 'Gateway callback failed.' } }));
    }
  });
  return new Promise<GatewayCallbackServer>((resolve, reject) => {
    const onError = (error: Error) => reject(error);
    server.once('error', onError);
    server.listen(0, '127.0.0.1', () => {
      server.off('error', onError);
      const address = server.address();
      if (!address || typeof address === 'string') {
        server.close();
        reject(new Error('Gateway callback server did not bind a loopback port.'));
        return;
      }
      let closing: Promise<void> | undefined;
      resolve({
        origin: `http://127.0.0.1:${address.port}`,
        close: () => {
          closing ??= new Promise<void>((done, fail) => {
            if (!server.listening) { done(); return; }
            server.close(error => (error ? fail(error) : done()));
            server.closeAllConnections?.();
          });
          return closing;
        },
      });
    });
  });
}


export interface GatewayCallbackRoutes {
  fetch(request: Request): Response | Promise<Response>;
}

export interface StartRustRuntimeSidecarOptions {
  
  gatewayRoutes?: GatewayCallbackRoutes;
  
  gatewayCallback?: (dispatch: (request: Request) => Response | Promise<Response>) => Promise<GatewayCallbackServer>;
  
  dataRoot?: string;
}


function serializeGatewayTools(raw: string | undefined): string {
  if (!raw) return JSON.stringify(LOCAL_GATEWAY_DEFAULT_TOOL_ENTRIES);
  try {
    return JSON.stringify(parseGatewayTools(raw));
  } catch {
    return raw;
  }
}










export function toolHostGatewayEnvironment(
  deployment: SynaxDeployment,
  supervisorEnv: NodeJS.ProcessEnv,
  env: NodeJS.ProcessEnv = process.env,
  localCallbackOrigin?: string,
): NodeJS.ProcessEnv {
  const url = env[GATEWAY_URL_ENV]?.trim();
  const token = env[GATEWAY_TOKEN_ENV]?.trim();
  const tools = env[GATEWAY_TOOLS_ENV]?.trim();
  if (deployment !== 'local') {
    return {
      ...(url ? { [GATEWAY_URL_ENV]: url } : {}),
      ...(token ? { [GATEWAY_TOKEN_ENV]: token } : {}),
      ...(tools ? { [GATEWAY_TOOLS_ENV]: tools } : {}),
    };
  }
  const controlToken = supervisorEnv[TOOL_HOST_TOKEN_ENV]?.trim();
  if (!controlToken) throw new Error(`${TOOL_HOST_TOKEN_ENV} is required for the local gateway callback.`);
  const callbackOrigin = localCallbackOrigin?.trim();
  if (!callbackOrigin) throw new Error('A local gateway callback server origin is required.');
  return {
    [GATEWAY_URL_ENV]: callbackOrigin,
    [GATEWAY_TOKEN_ENV]: controlToken,
    [GATEWAY_TOOLS_ENV]: serializeGatewayTools(tools),
  };
}

export async function startRustRuntimeSidecar(
  onRestart?: () => Promise<void>,
  options: StartRustRuntimeSidecarOptions = {},
): Promise<RustRuntimeSidecarHandle> {
  const deployment = synaxDeployment();
  
  const controlToken = randomBytes(32).toString('hex');
  const startCallback = options.gatewayCallback ?? startGatewayCallbackServer;
  let callback: GatewayCallbackServer | undefined;
  let supervisor: RustRuntimeSupervisor | undefined;
  try {
    
    if (deployment === 'local') {
      const routes = options.gatewayRoutes ?? createToolExecuteRoutes();
      callback = await startCallback((request) => routes.fetch(request));
    }
    const gatewayEnvironment = toolHostGatewayEnvironment(
      deployment,
      { [TOOL_HOST_TOKEN_ENV]: controlToken },
      process.env,
      callback?.origin,
    );
    setToolHostControlToken(gatewayEnvironment[GATEWAY_TOKEN_ENV]);
    const toolHost = await startToolHost({ token: controlToken, env: gatewayEnvironment });
    setActiveToolHost(toolHost ?? null);
    if (!toolHost && callback) { await callback.close().catch(() => {}); callback = undefined; }
    supervisor = new RustRuntimeSupervisor({
      onRestart,
      dataRoot: options.dataRoot,
      ...(toolHost ? { env: {
        ...toolHostEnvironment(toolHost),
        [GATEWAY_URL_ENV]: gatewayEnvironment[GATEWAY_URL_ENV],
        [GATEWAY_TOKEN_ENV]: gatewayEnvironment[GATEWAY_TOKEN_ENV],
      } } : {}),
    });
    supervisor.toolHost = toolHost;
    supervisor.gatewayCallback = callback;
    try { await supervisor.start(); return supervisor; }
    catch (error) { await supervisor.stop(); throw error; }
  } catch (error) {
    if (!supervisor) await callback?.close().catch(() => {});
    throw error;
  }
}
export async function stopRustRuntimeSidecar(handle: RustRuntimeSidecarHandle | null | undefined): Promise<void> {
  await handle?.stop();
  setActiveToolHost(null);
}
