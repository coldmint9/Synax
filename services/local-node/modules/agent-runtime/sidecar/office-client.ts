import net from 'node:net';
import { randomUUID } from 'node:crypto';
import { readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join } from 'node:path';
import {
  decodeEnvelope,
  encodeEnvelope,
  type SidecarBody,
  type SidecarOfficeExtractState,
} from './sidecar-protocol.js';















export const OFFICE_EXTRACT_CAPABILITY = 'office_extract';

export const OFFICE_DEFAULT_TIMEOUT_MS = 120_000;
export const OFFICE_DEFAULT_HANDSHAKE_TIMEOUT_MS = 5_000;

const MAX_FRAME_BYTES = 1024 * 1024;







export const OFFICE_TEXT_SPILL_DIR = 'synax-office-extract';
const TEXT_SPILL_ROOT = join(tmpdir(), OFFICE_TEXT_SPILL_DIR);


export type OfficeExtractErrorCode =
  | 'Unavailable'
  | 'InvalidRequest'
  | 'TooLarge'
  | 'Unsupported'
  | 'ParseFailed'
  | 'StorageFailed';

const OFFICE_FAILURE_CODES = new Set<string>([
  'Unavailable',
  'InvalidRequest',
  'TooLarge',
  'Unsupported',
  'ParseFailed',
  'StorageFailed',
]);







export class OfficeExtractError extends Error {
  readonly code: OfficeExtractErrorCode;
  readonly filename?: string;
  
  readonly cancelled: boolean;

  constructor(
    code: OfficeExtractErrorCode,
    message: string,
    context: { filename?: string; cancelled?: boolean; cause?: unknown } = {},
  ) {
    super(message);
    this.name = 'OfficeExtractError';
    this.code = code;
    this.filename = context.filename;
    this.cancelled = context.cancelled === true;
    if (context.cause !== undefined) this.cause = context.cause;
  }
}


export function toOfficeExtractError(error: unknown, filename?: string): OfficeExtractError {
  if (error instanceof OfficeExtractError) return error;
  const message = error instanceof Error ? error.message : String(error);
  return new OfficeExtractError('Unavailable', `office 抽取通道不可用：${message}`, {
    filename,
    cause: error,
  });
}







export function classifyOfficeErrorCode(
  code: string | undefined,
  message: string,
  filename?: string,
): OfficeExtractError {
  if (code && OFFICE_FAILURE_CODES.has(code))
    return new OfficeExtractError(code as OfficeExtractErrorCode, message, { filename });
  if (code === 'FORBIDDEN' || code === 'INVALID_COMMAND')
    return new OfficeExtractError('Unavailable', `office 抽取通道不可用（${code}）：${message}`, {
      filename,
    });
  return new OfficeExtractError('ParseFailed', code ? `${code}：${message}` : message, { filename });
}


export interface OfficeExtractTarget {
  
  path: string;
  filename: string;
  mediaType: string;
}


export interface OfficeExtractImageRef {
  path: string;
  mediaType: string;
  format: string;
  alt?: string;
  sheet?: string;
  anchor?: string;
}

export interface OfficeExtractStats {
  sheets: number;
  cells: number;
  slides: number;
  paragraphs: number;
  imagesTotal: number;
  truncated: boolean;
}







export type OfficeExtractState = SidecarOfficeExtractState;


export interface OfficeExtractResponse {
  requestId: string;
  text: string;
  warnings: string[];
  stats?: OfficeExtractStats;
  images: OfficeExtractImageRef[];
}

export interface OfficeClientOptions {
  socketPath: string;
  token: string;
  
  timeoutMs?: number;
  
  handshakeTimeoutMs?: number;
}


export type OfficeWireMessage =
  | { kind: 'hello'; token: string }
  | { kind: 'ready'; protocol: string; capabilities: string[] }
  | { kind: 'request'; requestId: string; filename: string; mediaType: string; path: string }
  | { kind: 'state'; state: OfficeExtractState }
  | { kind: 'error'; code: string; message: string }
  | { kind: 'other' };

function toBody(message: OfficeWireMessage): SidecarBody {
  switch (message.kind) {
    case 'hello':
      return { type: 'hello', token: message.token };
    case 'ready':
      
      return {
        type: 'ready',
        protocol: message.protocol,
        transport: 'unix',
        capabilities: message.capabilities,
      };
    case 'request':
      return {
        type: 'office_extract_command',
        requestId: message.requestId,
        filename: message.filename,
        mediaType: message.mediaType,
        path: message.path,
      };
    case 'state':
      return { type: 'office_extract_state', ...message.state };
    case 'error':
      return { type: 'error', code: message.code, message: message.message };
    case 'other':
      throw new Error('office 帧不支持编码 other 消息。');
  }
}







function officeState(
  body: Extract<SidecarBody, { type: 'office_extract_state' }>,
): OfficeExtractState {
  return {
    requestId: body.requestId,
    ok: body.ok,
    text: body.text,
    ...(body.textPath === undefined ? {} : { textPath: body.textPath }),
    ...(body.textChars === undefined ? {} : { textChars: body.textChars }),
    warnings: body.warnings,
    ...(body.stats === undefined ? {} : { stats: body.stats }),
    images: body.images,
    ...(body.error === undefined ? {} : { error: body.error }),
  };
}

function fromBody(body: SidecarBody): OfficeWireMessage {
  switch (body.type) {
    case 'hello':
      return { kind: 'hello', token: body.token };
    case 'ready':
      return { kind: 'ready', protocol: body.protocol, capabilities: body.capabilities };
    case 'office_extract_command':
      return {
        kind: 'request',
        requestId: body.requestId,
        filename: body.filename,
        mediaType: body.mediaType,
        path: body.path,
      };
    case 'office_extract_state':
      return { kind: 'state', state: officeState(body) };
    case 'error':
      return { kind: 'error', code: body.code, message: body.message };
    default:
      return { kind: 'other' };
  }
}







export function encodeOfficeWireMessage(
  message: OfficeWireMessage,
  envelopeRequestId = '',
): Uint8Array {
  return encodeEnvelope({
    requestId: envelopeRequestId,
    sessionId: '',
    epoch: 0,
    revision: 0,
    body: toBody(message),
  });
}


export function decodeOfficeWireMessage(bytes: Uint8Array): {
  requestId: string;
  message: OfficeWireMessage;
} {
  const envelope = decodeEnvelope(bytes);
  return { requestId: envelope.requestId, message: fromBody(envelope.body) };
}

function encodeFrame(message: OfficeWireMessage, requestId = ''): Buffer {
  const body = Buffer.from(encodeOfficeWireMessage(message, requestId));
  if (body.length > MAX_FRAME_BYTES) throw new Error('office 请求帧超过 sidecar 单帧上限。');
  const header = Buffer.alloc(4);
  header.writeUInt32BE(body.length);
  return Buffer.concat([header, body]);
}


interface AcceptedReply {
  response: OfficeExtractResponse;
  textPath?: string;
}


function acceptReply(
  message: OfficeWireMessage,
  requestId: string,
  target: OfficeExtractTarget,
): AcceptedReply {
  if (message.kind === 'state') {
    const state = message.state;
    if (!state.ok)
      throw classifyOfficeErrorCode(
        state.error?.code,
        state.error?.message ?? `${target.filename} 的 office 抽取失败。`,
        target.filename,
      );
    return {
      ...(state.textPath ? { textPath: state.textPath } : {}),
      response: {
        requestId: state.requestId || requestId,
        text: state.text,
        warnings: state.warnings,
        ...(state.stats ? { stats: state.stats } : {}),
        images: state.images,
      },
    };
  }
  if (message.kind === 'error')
    throw classifyOfficeErrorCode(message.code, message.message, target.filename);
  throw new OfficeExtractError('ParseFailed', `office 抽取收到意外回复：${message.kind}`, {
    filename: target.filename,
  });
}


function isSpillPath(path: string): boolean {
  return isAbsolute(path) && dirname(path) === TEXT_SPILL_ROOT;
}









async function hydrateSpilledText(
  reply: AcceptedReply,
  target: OfficeExtractTarget,
): Promise<OfficeExtractResponse> {
  const path = reply.textPath;
  if (!path) return reply.response;
  let text: string;
  try {
    text = await readFile(path, 'utf8');
  } catch (error) {
    throw new OfficeExtractError(
      'StorageFailed',
      `office 抽取文本已落盘但读取失败（${path}）：${
        error instanceof Error ? error.message : String(error)
      }`,
      { filename: target.filename, cause: error },
    );
  }
  if (isSpillPath(path)) await rm(path, { force: true }).catch(() => undefined);
  return { ...reply.response, text };
}

type PendingOfficeRequest = {
  settle: (message: OfficeWireMessage) => void;
  fail: (error: Error) => void;
};


export class OfficeExtractClient {
  private socket: net.Socket | undefined;
  private buffer = Buffer.alloc(0);
  private ready: Promise<{ protocol: string; capabilities: string[] }> | undefined;
  private readyResolve: ((value: { protocol: string; capabilities: string[] }) => void) | undefined;
  private readyReject: ((error: Error) => void) | undefined;
  private handshakeTimer?: ReturnType<typeof setTimeout>;
  private readonly pending = new Map<string, PendingOfficeRequest>();

  constructor(private readonly options: OfficeClientOptions) {}

  






  async extract(
    target: OfficeExtractTarget,
    options: { signal?: AbortSignal } = {},
  ): Promise<OfficeExtractResponse> {
    if (!target.path || !isAbsolute(target.path))
      throw new OfficeExtractError(
        'InvalidRequest',
        `office 抽取需要绝对路径：${target.path || '(空)'}`,
        { filename: target.filename },
      );
    const signal = options.signal;
    if (signal?.aborted)
      throw new OfficeExtractError('Unavailable', 'office 抽取已取消。', {
        filename: target.filename,
        cancelled: true,
      });

    const requestId = randomUUID();
    const frame = encodeFrame(
      {
        kind: 'request',
        requestId,
        filename: target.filename,
        mediaType: target.mediaType,
        path: target.path,
      },
      requestId,
    );
    const ready = await this.handshakeDeadline(target.filename);
    if (!ready.capabilities.includes(OFFICE_EXTRACT_CAPABILITY)) {
      
      this.close();
      throw new OfficeExtractError(
        'Unavailable',
        'Rust sidecar 未声明 office_extract 能力，请用新版 sidecar 重新构建。',
        { filename: target.filename },
      );
    }
    return this.dispatch(frame, requestId, target, signal);
  }

  
  close(): void {
    this.fail(new Error('office 抽取客户端已关闭。'));
  }

  private async handshakeDeadline(filename?: string): Promise<{
    protocol: string;
    capabilities: string[];
  }> {
    const timeoutMs = this.options.handshakeTimeoutMs ?? OFFICE_DEFAULT_HANDSHAKE_TIMEOUT_MS;
    try {
      return await this.withDeadline(this.connect(), timeoutMs, filename);
    } catch (error) {
      throw toOfficeExtractError(error, filename);
    }
  }

  private withDeadline<T>(promise: Promise<T>, milliseconds: number, filename?: string): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(
        () =>
          reject(
            new OfficeExtractError('Unavailable', `office 抽取通道握手超时（${milliseconds}ms）。`, {
              filename,
            }),
          ),
        Math.max(1, milliseconds),
      );
      promise.then(
        (value) => {
          clearTimeout(timer);
          resolve(value);
        },
        (error) => {
          clearTimeout(timer);
          reject(error);
        },
      );
    });
  }

  private connect(): Promise<{ protocol: string; capabilities: string[] }> {
    if (this.ready) return this.ready;
    const ready = new Promise<{ protocol: string; capabilities: string[] }>((resolve, reject) => {
      this.readyResolve = resolve;
      this.readyReject = reject;
    });
    this.ready = ready;
    const socket = net.createConnection(this.options.socketPath);
    this.socket = socket;
    socket.unref();
    this.handshakeTimer = setTimeout(
      () => this.fail(new Error('Runtime sidecar office handshake timed out.')),
      Math.max(1, this.options.handshakeTimeoutMs ?? OFFICE_DEFAULT_HANDSHAKE_TIMEOUT_MS),
    );
    socket.on('data', (chunk: Buffer) => {
      if (this.socket === socket) this.onData(chunk);
    });
    socket.on('error', (error: Error) => {
      if (this.socket === socket) this.fail(error);
    });
    socket.on('close', () => {
      if (this.socket === socket) this.fail(new Error('Runtime sidecar office connection closed.'));
    });
    socket.once('connect', () => {
      try {
        this.write(encodeFrame({ kind: 'hello', token: this.options.token }));
      } catch (error) {
        this.fail(error instanceof Error ? error : new Error(String(error)));
      }
    });
    return ready;
  }

  private dispatch(
    frame: Buffer,
    requestId: string,
    target: OfficeExtractTarget,
    signal?: AbortSignal,
  ): Promise<OfficeExtractResponse> {
    const timeoutMs = this.options.timeoutMs ?? OFFICE_DEFAULT_TIMEOUT_MS;
    return new Promise<OfficeExtractResponse>((resolve, reject) => {
      
      const deadline: { timer?: ReturnType<typeof setTimeout> } = {};
      
      const finish = (): boolean => {
        if (!this.pending.delete(requestId)) return false;
        if (deadline.timer) clearTimeout(deadline.timer);
        signal?.removeEventListener('abort', onAbort);
        return true;
      };
      const fail = (error: Error) => {
        if (finish()) reject(error);
      };
      const onAbort = () =>
        fail(
          new OfficeExtractError('Unavailable', 'office 抽取已取消。', {
            filename: target.filename,
            cancelled: true,
          }),
        );
      const settle = (message: OfficeWireMessage) => {
        if (!finish()) return;
        let accepted: AcceptedReply;
        try {
          accepted = acceptReply(message, requestId, target);
        } catch (error) {
          reject(error);
          return;
        }
        
        void hydrateSpilledText(accepted, target).then(resolve, reject);
      };
      deadline.timer = setTimeout(
        () =>
          fail(
            new OfficeExtractError(
              'Unavailable',
              `office 抽取超时（${timeoutMs}ms），请回退 TS 实现。`,
              { filename: target.filename },
            ),
          ),
        Math.max(1, timeoutMs),
      );
      this.pending.set(requestId, { settle, fail });
      if (signal?.aborted) {
        onAbort();
        return;
      }
      signal?.addEventListener('abort', onAbort, { once: true });
      try {
        this.write(frame);
      } catch (error) {
        fail(toOfficeExtractError(error, target.filename));
      }
    });
  }

  private write(frame: Buffer): void {
    if (!this.socket || this.socket.destroyed)
      throw new Error('Runtime sidecar office channel is not connected.');
    this.socket.write(frame);
  }

  private onData(chunk: Buffer): void {
    this.buffer = Buffer.concat([this.buffer, chunk]);
    while (this.buffer.length >= 4) {
      const size = this.buffer.readUInt32BE(0);
      if (size === 0 || size > MAX_FRAME_BYTES) {
        this.fail(new Error('office 帧超过 sidecar 单帧上限。'));
        return;
      }
      if (this.buffer.length < size + 4) return;
      const frame = this.buffer.subarray(4, size + 4);
      this.buffer = this.buffer.subarray(size + 4);
      try {
        const { requestId, message } = decodeOfficeWireMessage(frame);
        this.onMessage(requestId, message);
      } catch (error) {
        this.fail(error instanceof Error ? error : new Error(String(error)));
        return;
      }
    }
  }

  private onMessage(requestId: string, message: OfficeWireMessage): void {
    if (message.kind === 'ready' && this.readyResolve) {
      clearTimeout(this.handshakeTimer);
      this.handshakeTimer = undefined;
      const resolve = this.readyResolve;
      this.readyResolve = undefined;
      this.readyReject = undefined;
      resolve({ protocol: message.protocol, capabilities: message.capabilities });
      return;
    }
    
    if (message.kind === 'error' && requestId === '') {
      this.fail(classifyOfficeErrorCode(message.code, message.message));
      return;
    }
    this.pending.get(requestId)?.settle(message);
  }

  private fail(error: Error): void {
    clearTimeout(this.handshakeTimer);
    this.handshakeTimer = undefined;
    const socket = this.socket;
    this.socket = undefined;
    this.ready = undefined;
    this.buffer = Buffer.alloc(0);
    socket?.destroy();
    const reject = this.readyReject;
    this.readyResolve = undefined;
    this.readyReject = undefined;
    reject?.(error);
    for (const pending of this.pending.values()) pending.fail(error);
    this.pending.clear();
  }
}
