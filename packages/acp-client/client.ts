export type AcpMessage = Record<string, unknown>;
type RpcId = string | number;


export interface AcpTransport {
  send(message: string): void;
  subscribe(receive: (message: string) => void, disconnected: (reason?: Error) => void): () => void;
  close(): void;
}

export interface AcpInitializeResult extends AcpMessage {
  protocolVersion: 1;
  agentCapabilities?: AcpMessage;
}

export class AcpRpcError extends Error {
  constructor(readonly code: number, message: string, readonly data?: unknown) {
    super(message);
    this.name = 'AcpRpcError';
  }
}

export class AcpTransportError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'AcpTransportError';
  }
}

function record(value: unknown): value is AcpMessage {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function rpcId(value: unknown): value is RpcId {
  return typeof value === 'string' || (typeof value === 'number' && Number.isSafeInteger(value));
}

interface PendingRequest {
  resolve(value: unknown): void;
  reject(error: Error): void;
  timer?: ReturnType<typeof setTimeout>;
}

interface AcpClientOptions {
  onClose?: () => void;
  onNotification?: (method: string, params: AcpMessage) => void;
  onRequest?: (method: string, params: AcpMessage, signal: AbortSignal) => Promise<unknown>;
}

export class AcpClient {
  private readonly pending = new Map<RpcId, PendingRequest>();
  private readonly incoming = new Map<RpcId, AbortController>();
  private readonly unsubscribe: () => void;
  private nextId = 0;
  private closed: Error | undefined;
  private initialization: Promise<AcpInitializeResult> | undefined;

  constructor(private readonly transport: AcpTransport, private readonly options: AcpClientOptions = {}) {
    this.unsubscribe = transport.subscribe(
      message => this.receive(message),
      error => this.close(new AcpTransportError('ACP connection lost', { cause: error })),
    );
    if (this.closed) this.unsubscribe();
  }

  get isClosed(): boolean {
    return this.closed !== undefined;
  }

  initialize(params: AcpMessage = {}): Promise<AcpInitializeResult> {
    this.initialization ??= this.call('initialize', { ...params, protocolVersion: 1 }, 15_000)
      .then(result => {
        if (!record(result) || result.protocolVersion !== 1 ||
            (result.agentCapabilities !== undefined && !record(result.agentCapabilities))) {
          throw new AcpTransportError('Invalid or incompatible ACP handshake');
        }
        return result as AcpInitializeResult;
      });
    return this.initialization;
  }

  async request(method: string, params: AcpMessage, timeoutMs?: number): Promise<unknown> {
    if (!this.initialization) throw new AcpTransportError('Initialize ACP before sending requests');
    await this.initialization;
    return this.call(method, params, timeoutMs);
  }

  async notify(method: string, params: AcpMessage): Promise<void> {
    if (!this.initialization) throw new AcpTransportError('Initialize ACP before sending notifications');
    await this.initialization;
    this.send({ method, params });
  }

  close(reason = new AcpTransportError('ACP connection closed')): void {
    if (this.closed) return;
    this.closed = reason;
    for (const id of this.pending.keys()) this.take(id)?.reject(reason);
    for (const controller of this.incoming.values()) controller.abort(reason);
    this.incoming.clear();
    this.unsubscribe?.();
    try {
      this.transport.close();
    } finally {
      this.options.onClose?.();
    }
  }

  private call(method: string, params: AcpMessage, timeoutMs?: number): Promise<unknown> {
    return new Promise((resolve, reject) => {
      const id = ++this.nextId;
      const pending: PendingRequest = { resolve, reject };
      this.pending.set(id, pending);
      if (timeoutMs !== undefined) {
        pending.timer = setTimeout(() => {
          this.take(id)?.reject(new AcpTransportError(`ACP ${method} response timed out`));
        }, timeoutMs);
      }
      try {
        this.send({ id, method, params });
      } catch (error) {
        this.take(id)?.reject(error as Error);
      }
    });
  }

  private take(id: RpcId): PendingRequest | undefined {
    const pending = this.pending.get(id);
    if (!pending) return;
    this.pending.delete(id);
    clearTimeout(pending.timer);
    return pending;
  }

  private send(frame: AcpMessage): void {
    if (this.closed) throw this.closed;
    try {
      this.transport.send(JSON.stringify({ jsonrpc: '2.0', ...frame }));
    } catch (error) {
      const reason = new AcpTransportError('ACP message could not be sent', { cause: error });
      this.close(reason);
      throw reason;
    }
  }

  private receive(raw: string): void {
    if (this.closed) return;
    try {
      const frame: unknown = JSON.parse(raw);
      if (!record(frame) || frame.jsonrpc !== '2.0') throw new Error('Invalid JSON-RPC frame');
      if (typeof frame.method === 'string') {
        this.receiveCall(frame);
        return;
      }
      this.receiveResponse(frame);
    } catch (error) {
      this.close(new AcpTransportError('Invalid ACP message', { cause: error }));
    }
  }

  private receiveCall(frame: AcpMessage): void {
    const { id, method, params = {} } = frame;
    if ('result' in frame || 'error' in frame || !record(params)) throw new Error('Invalid JSON-RPC call');
    if (!('id' in frame)) {
      this.options.onNotification?.(method as string, params);
      return;
    }
    if (!rpcId(id) || this.incoming.has(id)) throw new Error('Invalid or duplicate JSON-RPC request ID');
    const controller = new AbortController();
    this.incoming.set(id, controller);
    void this.answer(id, method as string, params, controller);
  }

  private receiveResponse(frame: AcpMessage): void {
    const { id, error, result } = frame;
    if (!rpcId(id) || 'method' in frame || ('error' in frame) === ('result' in frame)) {
      throw new Error('Invalid JSON-RPC response');
    }
    if ('error' in frame) {
      if (!record(error) || typeof error.code !== 'number' || typeof error.message !== 'string') {
        throw new Error('Invalid JSON-RPC error');
      }
      this.take(id)?.reject(new AcpRpcError(error.code, error.message, error.data));
      return;
    }
    this.take(id)?.resolve(result);
  }

  private async answer(id: RpcId, method: string, params: AcpMessage, controller: AbortController) {
    try {
      if (!this.options.onRequest) throw new AcpRpcError(-32601, 'Method not found');
      const result = await this.options.onRequest(method, params, controller.signal);
      if (!this.closed) this.send({ id, result: result ?? null });
    } catch (error) {
      if (!this.closed) {
        const response = error instanceof AcpRpcError
          ? { code: error.code, message: error.message, data: error.data }
          : { code: -32603, message: 'Client could not handle the request' };
        try {
          this.send({ id, error: response });
        } catch {
          
        }
      }
    } finally {
      this.incoming.delete(id);
    }
  }
}
