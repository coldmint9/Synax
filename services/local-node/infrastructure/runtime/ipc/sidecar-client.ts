import net from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import { randomUUID } from 'node:crypto';
import { logger } from '../logger.js';
import {
  decodeEnvelope,
  encodeEnvelope,
  STORAGE_UPGRADE_STATUS_OPERATION,
  type SessionRepairResult,
  type SidecarBody,
  type SidecarEnvelope,
  type StorageUpgradeStatus,
} from '../../../../../packages/runtime-protocol/wire.js';

export interface RuntimeSidecarClientOptions {
  socketPath: string;
  token: string;
  requestTimeoutMs?: number;
  retryTimeoutMs?: number;
  
  bulkTimeoutMs?: number;
}







export const SESSION_UNAVAILABLE = 'session_unavailable';













const MANAGEMENT_CONTROL_OPERATIONS: ReadonlySet<string> = new Set([
  'session_patch',
  
  'stop_begin',
  'stop_unconfirmed',
  
  'session_submit',
  'session_stop',
  
]);

const MANAGEMENT_HISTORY_OPERATIONS: ReadonlySet<string> = new Set([
  
  'session_purge',
  'asset_purge_session',
]);


export function isSessionManagementOperation(
  type: 'control_command' | 'history_command',
  operation: string,
): boolean {
  return (type === 'control_command' ? MANAGEMENT_CONTROL_OPERATIONS : MANAGEMENT_HISTORY_OPERATIONS).has(operation);
}

type SidecarErrorBody = Extract<SidecarBody, { type: 'error' }> & { kind?: string };

export class RuntimeSidecarError extends Error {
  readonly code: string;
  readonly expected?: number;
  readonly actual?: number;
  readonly kind?: string;

  constructor(body: SidecarErrorBody) {
    super(body.message);
    this.name = 'RuntimeSidecarError';
    this.code = body.code;
    this.expected = body.expected;
    this.actual = body.actual;
    
    this.kind = typeof body.kind === 'string' ? body.kind : undefined;
  }
}









export const SIDECAR_NOT_READY_CODES: ReadonlySet<string> = new Set([
  'starting',
  'storage_unavailable',
  
  'upgrading',
]);


export function isSidecarNotReady(error: unknown): boolean {
  return error instanceof RuntimeSidecarError && SIDECAR_NOT_READY_CODES.has(error.code.toLowerCase());
}

export class RuntimeSidecarTransportError extends Error {
  
  readonly requestId?: string;
  readonly operation?: string;
  readonly sessionId?: string;
  readonly attempts?: number;
  readonly elapsedMs?: number;

  constructor(
    message: string,
    context: { requestId?: string; operation?: string; sessionId?: string; attempts?: number; elapsedMs?: number } = {},
  ) {
    super(message);
    this.name = 'RuntimeSidecarTransportError';
    this.requestId = context.requestId;
    this.operation = context.operation;
    this.sessionId = context.sessionId;
    this.attempts = context.attempts;
    this.elapsedMs = context.elapsedMs;
  }
}

function bounded<T>(promise: Promise<T>, milliseconds: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new RuntimeSidecarTransportError('Runtime sidecar handshake deadline exceeded.')), Math.max(1, milliseconds));
    promise.then(value => { clearTimeout(timer); resolve(value); }, error => { clearTimeout(timer); reject(error); });
  });
}

type PendingRequest = {
  resolve: (envelope: SidecarEnvelope) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
};






const EXECUTION_LEASE_REVALIDATE_MS = 1_000;

const SESSION_TAIL_TIMEOUT_MS = 3_000;


const BULK_REQUEST_TIMEOUT_MS = 10 * 60_000;
export const NORMAL_REQUEST_LIMIT = 512;
const CRITICAL_REQUEST_LIMIT = 64;
const NORMAL_REQUEST_BYTES = 32 * 1024 * 1024;
const CRITICAL_REQUEST_BYTES = 8 * 1024 * 1024;





const LEASE_MUTATING_CONTROL_OPERATIONS = new Set([
  "execution_open",
  "execution_close",
  "stop_begin",
  "stop_cancel",
  "session_patch",
  "compaction_lock",
  "compaction_unlock",
]);









const SESSION_ENGINE_ANSWER_OPERATIONS: ReadonlySet<string> = new Set([
  'session_answer_permission',
  'session_answer_interaction',
]);


export function isSessionEngineAnswerOperation(operation: string): boolean {
  return SESSION_ENGINE_ANSWER_OPERATIONS.has(operation);
}










const CRITICAL_CONTROL_OPERATIONS = new Set([
  "execution_open", "execution_close", "stop_begin", "stop_cancel", "stop_unconfirmed", "resume",
  ...SESSION_ENGINE_ANSWER_OPERATIONS,
]);


export function isCriticalControlOperation(operation: string): boolean {
  return CRITICAL_CONTROL_OPERATIONS.has(operation);
}

function criticalRequest(body: SidecarBody): boolean {
  return body.type === 'health' || (body.type === 'control_command' && isCriticalControlOperation(body.operation));
}









function bulkRequest(body: SidecarBody): boolean {
  return body.type === 'history_command' && body.operation === 'fork_copy';
}






function operationLabel(body: SidecarBody): string {
  switch (body.type) {
    case 'control_command': return `control:${body.operation}`;
    case 'history_command': return `history:${body.operation}`;
    case 'workspace_index_command': return `workspace:${body.operation}`;
    case 'flow_command': return `flow:${body.operation}`;
    default: return body.type;
  }
}

type ExecutionLeaseIdentity = {
  sessionId: string;
  runId: string;
  epoch: string;
  hostId: string;
};

function executionLeaseKey(context: ExecutionLeaseIdentity): string {
  return `${context.runId}/${context.epoch}/${context.hostId}`;
}









const executionLeaseChecks = new Map<string, { key: string; at: number }>();











const unavailableSessions = new Map<string, SidecarErrorBody>();

function unavailableKey(socketPath: string, sessionId: string): string {
  return `${socketPath}\u0000${sessionId}`;
}


export const PROJECTION_MISSING = 'PROJECTION_MISSING';









export const PROJECTION_MISSING_TTL_MS = 5 * 60_000;

const MAX_PROJECTION_MISSING_IDS = 512;

type ProjectionMissingEntry = { until: number; body: SidecarErrorBody };









const projectionMissingSessions = new Map<string, ProjectionMissingEntry>();











const projectionMissingGenerations = new Map<string, number>();

type ProjectionProbe = { promise: Promise<Uint8Array | null> };










const projectionProbes = new Map<string, ProjectionProbe>();


const PROJECTION_PROBE_RETRIES = 1;

function projectionGeneration(key: string): number {
  return projectionMissingGenerations.get(key) ?? 0;
}






function advanceProjectionGeneration(key: string): void {
  if (!projectionMissingGenerations.has(key) && projectionMissingGenerations.size >= MAX_PROJECTION_MISSING_IDS)
    projectionMissingGenerations.delete(projectionMissingGenerations.keys().next().value!);
  projectionMissingGenerations.set(key, projectionGeneration(key) + 1);
}

function projectionMissingError(body: SidecarErrorBody): RuntimeSidecarError {
  return new RuntimeSidecarError(body);
}


export interface SessionTailInput {
  sessionId: string;
  runId: string;
  after: number;
  textAfter: number;
}

export interface SessionBackgroundActivity {
  sessionIds: string[];
  superSessionIds: string[];
}

export interface SessionMaintenance {
  revision: string;
  pendingApprovals: string[];
  waitingInput: Array<{ id: string; activeRunId: string | null }>;
}

export class RuntimeSidecarClient {
  private criticalClient?: RuntimeSidecarClient;
  private bulkClient?: RuntimeSidecarClient;
  private socket: net.Socket | undefined;
  private buffer = Buffer.alloc(0);
  private ready: Promise<Extract<SidecarBody, { type: 'ready' }>> | undefined;
  private readyResolve: ((value: Extract<SidecarBody, { type: 'ready' }>) => void) | undefined;
  private readyReject: ((error: Error) => void) | undefined;
  private readonly pending = new Map<string, PendingRequest>();
  private readonly requestTimeoutMs: number;
  private handshakeTimer?: ReturnType<typeof setTimeout>;
  private readonly operationTails = new Map<string, Promise<void>>();
  private operationCount = 0;
  private operationBytes = 0;
  private readonly lifetime = new AbortController();

  constructor(private readonly options: RuntimeSidecarClientOptions, private readonly lane: 'normal' | 'critical' | 'bulk' = 'normal') {
    this.requestTimeoutMs = options.requestTimeoutMs ?? 30_000;
  }

  
  get coordinationKey(): string { return this.options.socketPath; }

  connect(): Promise<Extract<SidecarBody, { type: 'ready' }>> {
    if (this.lifetime.signal.aborted) return Promise.reject(new Error('Runtime sidecar client closed.'));
    if (this.ready) return this.ready;
    const ready = new Promise<Extract<SidecarBody, { type: 'ready' }>>((resolve, reject) => {
      this.readyResolve = resolve;
      this.readyReject = reject;
    });
    this.ready = ready;
    const socket = net.createConnection(this.options.socketPath);
    this.socket = socket;
    socket.unref();
    const fail = (error: Error) => { if (this.socket === socket) this.fail(error); };
    this.handshakeTimer = setTimeout(() => fail(new RuntimeSidecarTransportError('Runtime sidecar handshake timed out.')), this.requestTimeoutMs);
    socket.on('data', chunk => { if (this.socket === socket) this.onData(chunk); });
    socket.on('error', error => fail(new RuntimeSidecarTransportError(error.message)));
    socket.on('close', () => fail(new RuntimeSidecarTransportError('Runtime sidecar connection closed.')));
    socket.once('connect', () => {
      try {
        this.send({ requestId: '', sessionId: '', epoch: 0, revision: 0, body: { type: 'hello', token: this.options.token } });
      } catch (error) { fail(error instanceof Error ? error : new Error(String(error))); }
    });
    return ready;
  }

  async workspaceIndexCommand(operation: 'register' | 'list' | 'status', payload: unknown): Promise<Uint8Array> {
    const ready = await this.connect();
    if (!ready.capabilities.includes('workspace_index')) throw new Error('Rust sidecar must be rebuilt with workspace_index support.');
    const envelope = await this.request({ type: 'workspace_index_command', operation,
      payload: new TextEncoder().encode(JSON.stringify(payload)) }, '', 0, 0);
    return this.expect(envelope, 'workspace_index_state').stateJson;
  }

  async fileEditCommand(
    operation: 'check' | 'apply',
    payload: unknown,
    sessionId = '',
    requestId = randomUUID(),
  ): Promise<Uint8Array> {
    const ready = await this.connect();
    if (!ready.capabilities.includes('file_edit'))
      throw new RuntimeSidecarTransportError('Runtime sidecar does not support file_edit.');
    const envelope = await this.request(
      {
        type: 'file_edit_command',
        operation,
        payload: new TextEncoder().encode(JSON.stringify(payload)),
      },
      sessionId,
      0,
      0,
      requestId,
    );
    return this.expect(envelope, 'file_edit_state').stateJson;
  }

  




  async flowCommand(operation: string, payload: unknown): Promise<Uint8Array> {
    const ready = await this.connect();
    if (!ready.capabilities.includes('flow'))
      throw new RuntimeSidecarTransportError('Runtime sidecar does not support flow.');
    const envelope = await this.request({
      type: 'flow_command',
      operation,
      payload: new TextEncoder().encode(JSON.stringify(payload)),
    }, '', 0, 0);
    return this.expect(envelope, 'flow_state').stateJson;
  }

  async health(): Promise<Extract<SidecarBody, { type: 'health_response' }>> {
    return this.request({ type: 'health' }, '', 0, 0).then((envelope) => this.expect(envelope, 'health_response'));
  }

  













  async storageUpgradeStatus(): Promise<StorageUpgradeStatus> {
    const envelope = await this.request({
      type: 'history_command',
      operation: STORAGE_UPGRADE_STATUS_OPERATION,
      payload: new Uint8Array(),
    }, '', 0, 0);
    const body = this.expect(envelope, 'history_state');
    const state = JSON.parse(Buffer.from(body.stateJson).toString('utf8')) as Partial<StorageUpgradeStatus>;
    return {
      phase:
        state.phase === 'importing' || state.phase === 'starting' || state.phase === 'failed'
          ? state.phase
          : 'ready',
      done: Number(state.done ?? 0),
      total: Number(state.total ?? 0),
      failed: Number(state.failed ?? 0),
      ...(state.activity && { activity: state.activity }),
    };
  }

  










  async sessionRepair(sessionId: string, dryRun = true): Promise<SessionRepairResult> {
    const envelope = await this.request({ type: 'session_repair', dryRun }, sessionId, 0, 0);
    const body = this.expect(envelope, 'session_repair_state');
    
    if (!dryRun) this.forgetRecordedFailures(sessionId);
    const result = JSON.parse(Buffer.from(body.resultJson).toString('utf8')) as Partial<SessionRepairResult>;
    return {
      mode: result.mode === 'convert' ? 'convert' : 'truncate',
      keepFrames: Number(result.keepFrames ?? 0),
      dropFrames: Number(result.dropFrames ?? 0),
      keepCommit: Number(result.keepCommit ?? 0),
      missingPayloads: Number(result.missingPayloads ?? 0),
      ...(typeof result.quarantine === 'string' ? { quarantine: result.quarantine } : {}),
      ...(typeof result.frames === 'number' ? { frames: result.frames } : {}),
    };
  }

  async issueTicket(sessionId: string, clientId: string): Promise<Extract<SidecarBody, { type: 'ticket' }>> {
    this.assertSessionAvailable(sessionId);
    return this.request({ type: 'issue_ticket', clientId }, sessionId, 0, 0)
      .then(envelope => this.expect(envelope, 'ticket'));
  }

  async admitRun(input: {
    sessionId: string;
    requestId: string;
    bodyHash: string;
    queueItem?: unknown;
    runId: string;
    run?: unknown;
    epoch: number;
    revision: number;
  }): Promise<Extract<SidecarBody, { type: 'run_admission' }>> {
    return this.request({ type: 'admit_run', bodyHash: input.bodyHash, runId: input.runId,
      queueItemJson: input.queueItem ? new TextEncoder().encode(JSON.stringify(input.queueItem)) : undefined,
      runJson: input.run === undefined ? undefined : new TextEncoder().encode(JSON.stringify(input.run)) }, input.sessionId, input.epoch, input.revision, input.requestId)
      .then((envelope) => this.expect(envelope, 'run_admission'));
  }

  async finishRun(input: {
    sessionId: string; requestId: string; runId: string;
    status: 'completed' | 'failed' | 'cancelled' | 'interrupted' | 'blocked';
    epoch: number; revision: number; run?: unknown;
  }): Promise<Extract<SidecarBody, { type: 'snapshot_response' }>> {
    return this.request({ type: 'finish_run', runId: input.runId, status: input.status, runJson: input.run === undefined ? undefined : new TextEncoder().encode(JSON.stringify(input.run)) },
      input.sessionId, input.epoch, input.revision, input.requestId)
      .then(envelope => this.expect(envelope, 'snapshot_response'));
  }

  async appendStream(input: {
    sessionId: string;
    runId: string;
    producerId: string;
    producerSequence: number;
    epoch: number;
    revision: number;
    events: Array<{ kind: string; payload: Uint8Array }>;
    durability?: 'sync' | 'group_commit' | 'ephemeral';
  }): Promise<Extract<SidecarBody, { type: 'ack' }>> {
    const { sessionId, runId, producerId, producerSequence, epoch, revision, events, durability } = input;
    return this.request(
      { type: 'append_stream', runId, producerId, producerSequence, events, durability },
      sessionId,
      epoch,
      revision,
    ).then((envelope) => this.expect(envelope, 'ack'));
  }

  async uiSnapshot(sessionId: string): Promise<Uint8Array> {
    this.assertSessionAvailable(sessionId);
    const snapshot = await this.readUiSnapshot(sessionId);
    if (snapshot !== null) return snapshot;
    throw projectionMissingError(this.cachedProjectionMissing(sessionId));
  }

  




  async uiSnapshotIfPresent(sessionId: string): Promise<Uint8Array | null> {
    this.assertSessionAvailable(sessionId);
    return this.readUiSnapshot(sessionId);
  }

  async recordState(sessionId: string): Promise<Uint8Array> {
    this.assertSessionAvailable(sessionId);
    const state = await this.readRecordState(sessionId);
    if (state !== null) return state;
    throw projectionMissingError(this.cachedProjectionMissing(sessionId));
  }

  
  async recordStateIfPresent(sessionId: string): Promise<Uint8Array | null> {
    this.assertSessionAvailable(sessionId);
    return this.readRecordState(sessionId);
  }

  
  isProjectionMissing(sessionId: string): boolean {
    return this.liveProjectionMissing(sessionId) !== undefined;
  }

  
  async assertExecutionLease(context: ExecutionLeaseIdentity): Promise<void> {
    
    const key = executionLeaseKey(context);
    const checked = executionLeaseChecks.get(context.sessionId);
    if (checked?.key === key && Date.now() - checked.at < EXECUTION_LEASE_REVALIDATE_MS) return;
    await this.controlCommand({ sessionId: context.sessionId, requestId: randomUUID(),
      epoch: 0, revision: 0, operation: 'execution_check', payload: context });
    executionLeaseChecks.set(context.sessionId, { key, at: Date.now() });
  }

  async activateRun(input: { requestId?: string; sessionId: string; epoch: number; revision: number; run: unknown }): Promise<Extract<SidecarBody, { type: 'snapshot_response' }>> {
    return this.request({ type: 'activate_run', runJson: new TextEncoder().encode(JSON.stringify(input.run)) }, input.sessionId, input.epoch, input.revision, input.requestId)
      .then(envelope => this.expect(envelope, 'snapshot_response'));
  }

  async queueRead(sessionId: string): Promise<Uint8Array> {
    this.assertSessionAvailable(sessionId);
    return this.request({ type: 'queue_read' }, sessionId, 0, 0).then(envelope => this.expect(envelope, 'queue_state').queueJson);
  }

  async queueMutation(input: { sessionId: string; requestId: string; epoch: number; revision: number; operation: string; payload: unknown }): Promise<Uint8Array> {
    this.assertSessionAvailable(input.sessionId);
    return this.request({ type: 'queue_mutation', operation: input.operation,
      payload: new TextEncoder().encode(JSON.stringify(input.payload)) }, input.sessionId, input.epoch, input.revision, input.requestId)
      .then(envelope => this.expect(envelope, 'queue_state').queueJson);
  }

  async controlCommand(input: {
    sessionId: string;
    requestId: string;
    epoch: number;
    revision: number;
    operation: string;
    payload?: unknown;
    
    timeoutMs?: number;
    
    maxAttempts?: number;
  }): Promise<{ stateJson: Uint8Array; epoch: number; revision: number }> {
    
    if (isSessionEngineAnswerOperation(input.operation) && !input.requestId)
      throw new Error(`Runtime sidecar ${input.operation} requires the caller's request id.`);
    this.assertSessionAvailable(input.sessionId, isSessionManagementOperation('control_command', input.operation));
    
    const envelope = await this.request(
      {
        type: 'control_command',
        operation: input.operation,
        payload: new TextEncoder().encode(JSON.stringify(input.payload ?? null)),
      },
      input.sessionId,
      input.epoch,
      input.revision,
      input.requestId,
      { timeoutMs: input.timeoutMs, maxAttempts: input.maxAttempts },
    );
    
    const body = this.expect(envelope, 'control_state');
    
    if (LEASE_MUTATING_CONTROL_OPERATIONS.has(input.operation)) executionLeaseChecks.clear();
    return { stateJson: body.stateJson, epoch: envelope.epoch, revision: envelope.revision };
  }

  async historyCommand(input: {
    sessionId: string;
    requestId: string;
    operation: string;
    payload?: unknown;
  }): Promise<Uint8Array> {
    const management = isSessionManagementOperation('history_command', input.operation);
    this.assertSessionAvailable(input.sessionId, management);
    
    if (["history_sync", "object_value_chunk", "list_checkpoints", "head_read", "message_content", "context_measure"].includes(input.operation)) {
      return this.historyCommandGlobal(input);
    }
    
    const snapshot = management
      ? await this.fenceSnapshot(input.sessionId, 0, 0)
      : await this.snapshot(input.sessionId);
    const envelope = await this.request(
      {
        type: 'history_command',
        operation: input.operation,
        payload: new TextEncoder().encode(JSON.stringify(input.payload ?? null)),
      },
      input.sessionId,
      snapshot.epoch,
      snapshot.revision,
      input.requestId,
    );
    return this.expect(envelope, 'history_state').stateJson;
  }

  async historyCommandGlobal(input: {
    sessionId: string;
    requestId: string;
    operation: string;
    payload?: unknown;
  }): Promise<Uint8Array> {
    const envelope = await this.request(
      {
        type: 'history_command',
        operation: input.operation,
        payload: new TextEncoder().encode(JSON.stringify(input.payload ?? null)),
      },
      input.sessionId,
      0,
      0,
      input.requestId,
    );
    return this.expect(envelope, 'history_state').stateJson;
  }

  async sessionList(after?: string, view?: 'badges'): Promise<Uint8Array> {
    const envelope = await this.request({ type: 'session_list', after, ...(view ? { view } : {}) }, '', 0, 0);
    const json = this.expect(envelope, 'session_list_response').sessionsJson;
    this.observeSessionRows(json);
    return json;
  }

  async sessionBackgroundActivity(): Promise<SessionBackgroundActivity> {
    const sessionIds: string[] = [];
    const superSessionIds: string[] = [];
    let after: string | undefined;
    do {
      const envelope = await this.request({ type: 'session_list', view: 'background_activity', after }, '', 0, 0);
      const { sessionsJson } = this.expect(envelope, 'session_list_response');
      const page = JSON.parse(Buffer.from(sessionsJson).toString('utf8')) as SessionBackgroundActivity & { next?: string };
      if (page.next && page.next === after) throw new Error('Background activity cursor did not advance');
      for (const id of page.sessionIds) sessionIds.push(id);
      for (const id of page.superSessionIds) superSessionIds.push(id);
      after = page.next;
    } while (after);
    return { sessionIds, superSessionIds };
  }

  async sessionMaintenance(): Promise<SessionMaintenance> {
    const pendingApprovals: string[] = [];
    const waitingInput: SessionMaintenance['waitingInput'] = [];
    let revision: string | undefined;
    let after: string | undefined;
    do {
      const envelope = await this.request({ type: 'session_list', view: 'maintenance', after }, '', 0, 0);
      const { sessionsJson } = this.expect(envelope, 'session_list_response');
      const page = JSON.parse(Buffer.from(sessionsJson).toString('utf8')) as SessionMaintenance & { next?: string };
      if (!page.revision) throw new Error('Session maintenance response is missing its revision');
      if (page.next && page.next === after) throw new Error('Session maintenance cursor did not advance');
      
      
      revision = revision === undefined || revision === page.revision ? page.revision : '';
      for (const id of page.pendingApprovals) pendingApprovals.push(id);
      for (const item of page.waitingInput) waitingInput.push(item);
      after = page.next;
    } while (after);
    return { revision, pendingApprovals, waitingInput };
  }

  async sessionSummary(id: string): Promise<Uint8Array> {
    const envelope = await this.request({ type: 'session_list', id }, '', 0, 0);
    const json = this.expect(envelope, 'session_list_response').sessionsJson;
    this.observeSessionRows(json);
    return json;
  }

  async resetTestRuntime(): Promise<void> {
    await this.historyCommandGlobal({
      sessionId: "__test__",
      requestId: `test-reset:${randomUUID()}`,
      operation: "test_reset_runtime",
      payload: {},
    });
    
    const prefix = `${this.options.socketPath}\u0000`;
    for (const key of unavailableSessions.keys()) if (key.startsWith(prefix)) unavailableSessions.delete(key);
    for (const key of [...projectionMissingSessions.keys(), ...projectionMissingGenerations.keys()])
      if (key.startsWith(prefix)) this.invalidateProjectionMissing(key);
    for (const key of projectionProbes.keys()) if (key.startsWith(prefix)) projectionProbes.delete(key);
  }

  async importProjection(sessionId: string, snapshotJson: Uint8Array): Promise<Uint8Array> {
    this.assertSessionAvailable(sessionId);
    const envelope = await this.request({ type: 'import_projection', snapshotJson }, sessionId, 0, 0, `import-projection:${sessionId}`);
    const snapshot = this.expect(envelope, 'import_projection_response').snapshotJson;
    
    this.forgetProjectionMissing(sessionId);
    return snapshot;
  }

  async importStream(sessionId: string, eventsJson: Uint8Array): Promise<Uint8Array> {
    this.assertSessionAvailable(sessionId);
    const envelope = await this.request({ type: 'import_stream', eventsJson }, sessionId, 0, 0, `import-stream:${sessionId}`);
    const snapshot = this.expect(envelope, 'import_stream_response').snapshotJson;
    this.forgetProjectionMissing(sessionId);
    return snapshot;
  }

  async seedUi(sessionId: string, sessionJson: Uint8Array): Promise<Uint8Array> {
    this.assertSessionAvailable(sessionId);
    return this.request({ type: 'seed_ui', sessionJson }, sessionId, 0, 0)
      .then(envelope => {
        const snapshot = this.expect(envelope, 'ui_snapshot_response').snapshotJson;
        this.forgetProjectionMissing(sessionId);
        return snapshot;
      });
  }

  async snapshot(sessionId: string, epoch = 0, revision = 0): Promise<Extract<SidecarBody, { type: 'snapshot_response' }>> {
    this.assertSessionAvailable(sessionId);
    return this.fenceSnapshot(sessionId, epoch, revision);
  }

  





  async controlFence(
    sessionId: string,
    operation: string,
    epoch = 0,
    revision = 0,
  ): Promise<Extract<SidecarBody, { type: 'snapshot_response' }>> {
    if (isSessionManagementOperation('control_command', operation)) return this.fenceSnapshot(sessionId, epoch, revision);
    return this.snapshot(sessionId, epoch, revision);
  }

  
  isSessionUnavailable(sessionId: string): boolean {
    return unavailableSessions.has(unavailableKey(this.options.socketPath, sessionId));
  }

  private fenceSnapshot(
    sessionId: string,
    epoch: number,
    revision: number,
  ): Promise<Extract<SidecarBody, { type: 'snapshot_response' }>> {
    return this.request({ type: 'snapshot' }, sessionId, epoch, revision)
      .then((envelope) => this.expect(envelope, 'snapshot_response'));
  }

  async replay(sessionId: string, after: number): Promise<Extract<SidecarBody, { type: 'event_batch' }>> {
    this.assertSessionAvailable(sessionId);
    return this.request({ type: 'replay', after }, sessionId, 0, 0)
      .then((envelope) => this.expect(envelope, 'event_batch'));
  }

  
  async sessionTail(input: SessionTailInput): Promise<Uint8Array> {
    const { sessionId, runId, after, textAfter } = input;
    if (!sessionId || !runId)
      throw new RuntimeSidecarTransportError('Session tail requires a session id and a run id.');
    if (!Number.isSafeInteger(after) || after < 0 || !Number.isSafeInteger(textAfter) || textAfter < 0)
      throw new RuntimeSidecarTransportError('Invalid session tail cursor.');
    
    const result = await this.controlCommand({
      sessionId,
      requestId: `session-tail:${sessionId}:${runId}:${after}:${textAfter}`,
      epoch: 0,
      revision: 0,
      operation: 'session_tail',
      payload: { sessionId, runId, after, textAfter },
      timeoutMs: SESSION_TAIL_TIMEOUT_MS,
      maxAttempts: 2,
    });
    return result.stateJson;
  }

  close(): void {
    this.lifetime.abort();
    this.criticalClient?.close();
    this.bulkClient?.close();
    this.fail(new Error('Runtime sidecar client closed.'));
  }

  private async request(
    body: SidecarBody,
    sessionId: string,
    epoch: number,
    revision: number,
    requestId: string = randomUUID(),
    limits: { timeoutMs?: number; maxAttempts?: number } = {},
  ): Promise<SidecarEnvelope> {
    if (this.lifetime.signal.aborted) throw new Error('Runtime sidecar client closed.');
    if (this.lane === 'normal' && criticalRequest(body)) {
      this.criticalClient ??= new RuntimeSidecarClient(this.options, 'critical');
      return this.criticalClient.request(body, sessionId, epoch, revision, requestId, limits);
    }
    if (this.lane === 'normal' && bulkRequest(body)) {
      this.bulkClient ??= new RuntimeSidecarClient(this.options, 'bulk');
      return this.bulkClient.request(body, sessionId, epoch, revision, requestId, limits);
    }
    if (this.operationCount >= (this.lane === 'critical' ? CRITICAL_REQUEST_LIMIT : NORMAL_REQUEST_LIMIT)) throw new Error('Runtime sidecar request queue is full.');
    const frame = this.encode({ requestId, sessionId, epoch, revision, body });
    if (this.operationBytes + frame.length > (this.lane === 'critical' ? CRITICAL_REQUEST_BYTES : NORMAL_REQUEST_BYTES)) throw new Error('Runtime sidecar request byte budget is full.');
    
    const previous = this.operationTails.get(requestId) ?? Promise.resolve();
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const tail = previous.then(() => gate);
    this.operationTails.set(requestId, tail);
    this.operationCount++; this.operationBytes += frame.length;
    const operation = operationLabel(body);
    const startedAt = Date.now();
    const bulk = this.lane === 'bulk';
    const attemptTimeout = limits.timeoutMs ?? (bulk ? BULK_REQUEST_TIMEOUT_MS : this.requestTimeoutMs);
    const budget = bulk
      ? this.options.bulkTimeoutMs ?? BULK_REQUEST_TIMEOUT_MS
      : limits.maxAttempts !== undefined
        ? attemptTimeout * limits.maxAttempts
        : this.options.retryTimeoutMs ?? 45_000;
    const deadline = startedAt + budget;
    let attempt = 0;
    let lastFailure: unknown;
    try {
      await previous;
      if (this.lifetime.signal.aborted) throw new Error('Runtime sidecar client closed.');
      for (;;) {
        if (Date.now() >= deadline) throw lastFailure ?? new RuntimeSidecarTransportError('Runtime retry deadline exceeded.', {
          requestId, operation, sessionId, attempts: attempt, elapsedMs: Date.now() - startedAt,
        });
        try {
          const response = await this.attempt(
            frame,
            requestId,
            body.type === 'append_stream',
            Math.min(deadline, Date.now() + attemptTimeout),
            { operation, sessionId, attempt: ++attempt, startedAt },
          );
          if (response.body.type === 'error') {
            
            this.noteSessionError(sessionId, response.body);
            if (['BACKPRESSURE', 'DURABILITY_UNKNOWN'].includes(response.body.code)) throw new RuntimeSidecarError(response.body);
          }
          return response;
        } catch (error) {
          lastFailure = error;
          const retryable = error instanceof RuntimeSidecarTransportError ||
            (error instanceof RuntimeSidecarError && ['BACKPRESSURE', 'DURABILITY_UNKNOWN'].includes(error.code));
          if (!retryable || this.lifetime.signal.aborted || Date.now() >= deadline) throw error;
          if (limits.maxAttempts !== undefined && attempt >= limits.maxAttempts) throw error;
          if (limits.maxAttempts === undefined) {
            await delay(Math.min(100 * 2 ** Math.min(Math.max(attempt - 1, 0), 4), 1000, deadline - Date.now()), undefined, { signal: this.lifetime.signal });
          }
        }
      }
    } finally {
      release();
      if (this.operationTails.get(requestId) === tail) this.operationTails.delete(requestId);
      this.operationCount--; this.operationBytes -= frame.length;
    }
  }

  private async attempt(
    frame: Buffer,
    requestId: string,
    append: boolean,
    deadline: number,
    context: { operation: string; sessionId: string; attempt: number; startedAt: number },
  ): Promise<SidecarEnvelope> {
    const ready = await bounded(this.connect(), deadline - Date.now());
    if (append && !ready.capabilities.includes('append_receipts')) throw new Error('Runtime sidecar does not support durable append receipts.');
    if (this.lifetime.signal.aborted) throw new Error('Runtime sidecar client closed.');
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        
        this.pending.delete(requestId);
        const elapsedMs = Date.now() - context.startedAt;
        
        reject(new RuntimeSidecarTransportError(
          `Runtime sidecar request timed out: ${requestId} (operation=${context.operation} session=${context.sessionId || '-'} lane=${this.lane} attempts=${context.attempt} elapsed=${elapsedMs}ms)`,
          { requestId, operation: context.operation, sessionId: context.sessionId, attempts: context.attempt, elapsedMs },
        ));
      }, Math.max(1, deadline - Date.now()));
      this.pending.set(requestId, { resolve, reject, timer });
      try { this.write(frame); }
      catch (error) {
        clearTimeout(timer); this.pending.delete(requestId);
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }

  





  private assertSessionAvailable(sessionId: string, management = false): void {
    if (!sessionId || management) return;
    const stored = unavailableSessions.get(unavailableKey(this.options.socketPath, sessionId));
    if (stored) throw new RuntimeSidecarError(stored);
  }

  





  private readUiSnapshot(sessionId: string): Promise<Uint8Array | null> {
    return this.readProjection(sessionId, 'ui_snapshot', () =>
      this.request({ type: 'ui_snapshot' }, sessionId, 0, 0)
        .then(envelope => this.expect(envelope, 'ui_snapshot_response').snapshotJson));
  }

  private readRecordState(sessionId: string): Promise<Uint8Array | null> {
    return this.readProjection(sessionId, 'record_state', () =>
      this.request({ type: 'record_state' }, sessionId, 0, 0)
        .then(envelope => this.expect(envelope, 'record_state_response').stateJson));
  }

  private readProjection(
    sessionId: string,
    kind: 'ui_snapshot' | 'record_state',
    read: () => Promise<Uint8Array>,
  ): Promise<Uint8Array | null> {
    if (!sessionId) return read();
    if (this.liveProjectionMissing(sessionId)) return Promise.resolve(null);
    const key = `${unavailableKey(this.options.socketPath, sessionId)}\u0000${kind}`;
    const inFlight = projectionProbes.get(key);
    if (inFlight) return inFlight.promise;
    
    const record: ProjectionProbe = { promise: this.runProjectionProbe(sessionId, read) };
    record.promise = record.promise.finally(() => {
      if (projectionProbes.get(key) === record) projectionProbes.delete(key);
    });
    projectionProbes.set(key, record);
    return record.promise;
  }

  private async runProjectionProbe(
    sessionId: string,
    read: () => Promise<Uint8Array>,
  ): Promise<Uint8Array | null> {
    const key = unavailableKey(this.options.socketPath, sessionId);
    for (let attempt = 0; ; attempt += 1) {
      
      const generation = projectionGeneration(key);
      try {
        const value = await read();
        this.forgetProjectionMissing(sessionId);
        return value;
      } catch (error) {
        if (!(error instanceof RuntimeSidecarError) || error.code !== PROJECTION_MISSING) throw error;
        
        if (projectionGeneration(key) !== generation && attempt < PROJECTION_PROBE_RETRIES) continue;
        this.noteProjectionMissing(sessionId, error);
        return null;
      }
    }
  }

  




  private cachedProjectionMissing(sessionId: string): SidecarErrorBody {
    return this.liveProjectionMissing(sessionId)?.body ?? {
      type: 'error',
      code: PROJECTION_MISSING,
      message: 'Session has no runtime projection.',
    };
  }

  private liveProjectionMissing(sessionId: string): ProjectionMissingEntry | undefined {
    if (!sessionId) return undefined;
    const key = unavailableKey(this.options.socketPath, sessionId);
    const entry = projectionMissingSessions.get(key);
    if (!entry) return undefined;
    
    if (entry.until > Date.now()) return entry;
    projectionMissingSessions.delete(key);
    return undefined;
  }

  private noteProjectionMissing(sessionId: string, error: RuntimeSidecarError): void {
    if (!sessionId) return;
    const key = unavailableKey(this.options.socketPath, sessionId);
    const existing = this.liveProjectionMissing(sessionId);
    
    if (!existing) {
      logger.warn(
        { sessionId, code: error.code },
        '[runtime-sidecar] session has no runtime projection; projection reads are backed off',
      );
      if (projectionMissingSessions.size >= MAX_PROJECTION_MISSING_IDS)
        projectionMissingSessions.delete(projectionMissingSessions.keys().next().value!);
    }
    projectionMissingSessions.set(key, {
      until: Date.now() + PROJECTION_MISSING_TTL_MS,
      body: {
        type: 'error',
        code: PROJECTION_MISSING,
        message: error.message || 'Session has no runtime projection.',
      },
    });
  }

  private forgetProjectionMissing(sessionId: string): void {
    if (!sessionId) return;
    this.invalidateProjectionMissing(unavailableKey(this.options.socketPath, sessionId));
  }

  
  private invalidateProjectionMissing(key: string): void {
    projectionMissingSessions.delete(key);
    advanceProjectionGeneration(key);
  }

  
  private forgetRecordedFailures(sessionId: string): void {
    if (!sessionId) return;
    const key = unavailableKey(this.options.socketPath, sessionId);
    unavailableSessions.delete(key);
    this.invalidateProjectionMissing(key);
  }

  private noteSessionError(sessionId: string, body: SidecarErrorBody): void {
    if (!sessionId || body.code !== SESSION_UNAVAILABLE) return;
    unavailableSessions.set(unavailableKey(this.options.socketPath, sessionId), body);
  }

  









  private observeSessionRows(json: Uint8Array): void {
    let page: unknown;
    try { page = JSON.parse(Buffer.from(json).toString('utf8')); }
    catch { return;
    }
    if (typeof page !== 'object' || page === null) return;
    const prefix = `${this.options.socketPath}\u0000`;
    const unavailableIds = (page as { unavailable?: unknown }).unavailable;
    if (Array.isArray(unavailableIds)) {
      
      const listed = new Map<string, string | undefined>();
      for (const item of unavailableIds) {
        if (typeof item === 'string') { if (item) listed.set(item, undefined); continue; }
        if (typeof item !== 'object' || item === null) continue;
        const { id, kind } = item as { id?: unknown; kind?: unknown };
        if (typeof id === 'string' && id) listed.set(id, typeof kind === 'string' ? kind : undefined);
      }
      for (const key of unavailableSessions.keys())
        if (key.startsWith(prefix) && !listed.has(key.slice(prefix.length))) unavailableSessions.delete(key);
      for (const [id, kind] of listed) this.markUnavailable(id, kind);
      return;
    }
    const rows = (page as { items?: unknown }).items;
    if (!Array.isArray(rows)) return;
    const objects = rows.filter((row): row is Record<string, unknown> => typeof row === 'object' && row !== null);
    if (!objects.some(row => 'unavailable' in row)) return;
    for (const row of objects) {
      const id = row.id;
      if (typeof id !== 'string' || !id) continue;
      
      if (!('unavailable' in row)) continue;
      const marker = row.unavailable;
      if (marker === null || marker === false) unavailableSessions.delete(unavailableKey(this.options.socketPath, id));
      else this.markUnavailable(id);
    }
  }

  private markUnavailable(sessionId: string, kind?: string): void {
    const key = unavailableKey(this.options.socketPath, sessionId);
    const recorded = unavailableSessions.get(key);
    
    if (recorded && (!kind || recorded.kind === kind)) return;
    unavailableSessions.set(key, {
      type: 'error', code: SESSION_UNAVAILABLE, message: 'Session is unavailable.',
      ...(kind ? { kind } : {}),
    });
  }

  private expect<T extends SidecarBody['type']>(envelope: SidecarEnvelope, type: T): Extract<SidecarBody, { type: T }> {
    if (envelope.body.type === 'error') throw new RuntimeSidecarError(envelope.body);
    if (envelope.body.type !== type) throw new Error(`Expected sidecar ${type}, received ${envelope.body.type}.`);
    return envelope.body as Extract<SidecarBody, { type: T }>;
  }

  private encode(envelope: SidecarEnvelope): Buffer {
    const body = Buffer.from(encodeEnvelope(envelope));
    if (body.length > 1024 * 1024) throw new Error('Runtime sidecar frame exceeds the client limit.');
    const header = Buffer.alloc(4); header.writeUInt32BE(body.length);
    return Buffer.concat([header, body]);
  }
  private send(envelope: SidecarEnvelope): void { this.write(this.encode(envelope)); }
  private write(frame: Buffer): void {
    if (!this.socket || this.socket.destroyed) throw new RuntimeSidecarTransportError('Runtime sidecar is not connected.');
    if (this.socket.writableLength + frame.length > (this.lane === 'critical' ? CRITICAL_REQUEST_BYTES : NORMAL_REQUEST_BYTES)) throw new Error('Runtime sidecar socket byte budget is full.');
    this.socket.write(frame);
  }

  private onData(chunk: Buffer): void {
    this.buffer = Buffer.concat([this.buffer, chunk]);
    while (this.buffer.length >= 4) {
      const size = this.buffer.readUInt32BE(0);
      if (size === 0 || size > 1024 * 1024) {
        this.fail(new Error('Runtime sidecar frame exceeds the client limit.'));
        return;
      }
      if (this.buffer.length < size + 4) return;
      const frame = this.buffer.subarray(4, size + 4);
      this.buffer = this.buffer.subarray(size + 4);
      try {
        this.onEnvelope(decodeEnvelope(frame));
      } catch (error) {
        this.fail(error instanceof Error ? error : new Error(String(error)));
        return;
      }
    }
  }

  private onEnvelope(envelope: SidecarEnvelope): void {
    if (envelope.body.type === 'ready' && this.readyResolve) {
      if (envelope.body.protocol !== 'synax.runtime.v2') {
        this.fail(new Error(`Unsupported runtime sidecar protocol: ${envelope.body.protocol}`));
        return;
      }
      clearTimeout(this.handshakeTimer);
      this.handshakeTimer = undefined;
      this.readyResolve(envelope.body);
      this.readyResolve = undefined;
      this.readyReject = undefined;
      return;
    }
    if (envelope.body.type === 'error' && envelope.requestId === '') {
      this.fail(new RuntimeSidecarError(envelope.body));
      return;
    }
    const pending = this.pending.get(envelope.requestId);
    if (!pending) return;
    this.pending.delete(envelope.requestId);
    clearTimeout(pending.timer);
    pending.resolve(envelope);
  }

  private fail(error: Error): void {
    clearTimeout(this.handshakeTimer);
    this.handshakeTimer = undefined;
    const socket = this.socket;
    this.socket = undefined;
    this.ready = undefined;
    this.buffer = Buffer.alloc(0);
    socket?.destroy();
    this.readyReject?.(error);
    this.readyResolve = undefined;
    this.readyReject = undefined;
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(error);
    }
    this.pending.clear();
  }
}
