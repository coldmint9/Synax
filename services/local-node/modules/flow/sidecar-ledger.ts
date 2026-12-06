import type { FlowChannel, FlowEvent, FlowMember } from '../../../../packages/contracts/flow.js';
import type { FlowChannelDraft, FlowChannelPatch } from './flow-ports.js';
import {
  RuntimeSidecarClient,
  RuntimeSidecarError,
} from '../agent-runtime/sidecar/sidecar-client.js';
import {
  FlowLedgerError,
  type FlowAppendDraft,
  type FlowAppendResult,
  type FlowLedger,
  type FlowMetaRecord,
  type FlowReadQuery,
  type FlowReadResult,
} from './flow-ports.js';
import { flowPayloadHash } from './memory-ledger.js';





export type FlowLedgerOperation =
  | 'createChannel'
  | 'getChannel'
  | 'listChannels'
  | 'patchChannel'
  | 'deleteChannel'
  | 'clearChannelHistory'
  | 'listMembers'
  | 'putMember'
  | 'removeMember'
  | 'append'
  | 'read'
  | 'getMeta'
  | 'listMeta'
  | 'putMeta';


export type FlowCommandInvoker = (operation: FlowLedgerOperation, payload: unknown) => Promise<Uint8Array>;


let connection: { socketPath: string; token: string; client: RuntimeSidecarClient } | undefined;


export function flowSidecarConfigured(): boolean {
  return Boolean(process.env.SYNAX_RUNTIME_SIDECAR_SOCKET && process.env.SYNAX_RUNTIME_SIDECAR_TOKEN);
}

export function flowSidecarClient(): RuntimeSidecarClient | undefined {
  if (!flowSidecarConfigured()) return undefined;
  const socketPath = process.env.SYNAX_RUNTIME_SIDECAR_SOCKET as string;
  const token = process.env.SYNAX_RUNTIME_SIDECAR_TOKEN as string;
  if (!connection || connection.socketPath !== socketPath || connection.token !== token) {
    connection?.client.close();
    connection = { socketPath, token, client: new RuntimeSidecarClient({ socketPath, token }) };
  }
  return connection.client;
}

export function closeFlowSidecar(): void {
  connection?.client.close();
  connection = undefined;
}


export async function flowSidecarSupportsFlow(client: RuntimeSidecarClient): Promise<boolean> {
  try {
    const ready = await client.connect();
    return ready.capabilities.includes('flow');
  } catch {
    return false;
  }
}

const LEDGER_CODES: ReadonlySet<FlowLedgerError['code']> = new Set([
  'NOT_FOUND',
  'PAYLOAD_TOO_LARGE',
  'IDEMPOTENCY_CONFLICT',
  'VERSION_CONFLICT',
  'VALIDATION',
  'UNAVAILABLE',
]);









const TRANSPORT_CODES: Readonly<Record<string, FlowLedgerError['code']>> = {
  RESPONSE_TOO_LARGE: 'PAYLOAD_TOO_LARGE',
};





function ledgerErrorFromSidecar(error: RuntimeSidecarError): FlowLedgerError {
  const reported = TRANSPORT_CODES[error.code] ?? error.code;
  const code = LEDGER_CODES.has(reported as FlowLedgerError['code'])
    ? (reported as FlowLedgerError['code'])
    : 'UNAVAILABLE';
  return new FlowLedgerError(error.message, code);
}

function decodeReply(bytes: Uint8Array, operation: FlowLedgerOperation): unknown {
  try {
    return JSON.parse(Buffer.from(bytes).toString('utf8')) as unknown;
  } catch (error) {
    throw new FlowLedgerError(
      `Flow sidecar returned an unreadable ${operation} reply: ${error instanceof Error ? error.message : String(error)}`,
      'UNAVAILABLE',
    );
  }
}

export interface SidecarFlowLedgerOptions {
  
  command?: FlowCommandInvoker;
  client?: RuntimeSidecarClient;
}










export class SidecarFlowLedger implements FlowLedger {
  private readonly command: FlowCommandInvoker;

  constructor(options: SidecarFlowLedgerOptions = {}) {
    const client = options.client;
    if (options.command) {
      this.command = options.command;
    } else if (client) {
      this.command = (operation, payload) => client.flowCommand(operation, payload);
    } else {
      this.command = (operation, payload) => {
        const connected = flowSidecarClient();
        if (!connected) throw new FlowLedgerError('Runtime sidecar is not configured.', 'UNAVAILABLE');
        return connected.flowCommand(operation, payload);
      };
    }
  }

  private async invoke(operation: FlowLedgerOperation, payload: unknown): Promise<unknown> {
    try {
      return decodeReply(await this.command(operation, payload), operation);
    } catch (error) {
      if (error instanceof FlowLedgerError) throw error;
      if (error instanceof RuntimeSidecarError) throw ledgerErrorFromSidecar(error);
      throw error;
    }
  }

  async createChannel(input: { channel: FlowChannelDraft; members: FlowMember[] }): Promise<FlowChannel> {
    return asChannel(await this.invoke('createChannel', { channel: input.channel, members: input.members }));
  }

  async getChannel(channelId: string): Promise<FlowChannel> {
    return asChannel(await this.invoke('getChannel', { channelId }));
  }

  async listChannels(projectId?: string): Promise<FlowChannel[]> {
    return asArray(await this.invoke('listChannels', projectId === undefined ? {} : { projectId }), asChannel);
  }

  async patchChannel(channelId: string, patch: FlowChannelPatch): Promise<FlowChannel> {
    return asChannel(await this.invoke('patchChannel', { channelId, patch }));
  }

  async deleteChannel(channelId: string): Promise<void> {
    await this.invoke('deleteChannel', { channelId });
  }

  async clearChannelHistory(channelId: string): Promise<{ headSeq: number; floorSeq: number }> {
    const result = (await this.invoke('clearChannelHistory', { channelId })) as {
      headSeq?: unknown;
      floorSeq?: unknown;
    } | null;
    if (!result || typeof result.headSeq !== 'number' || typeof result.floorSeq !== 'number')
      throw new FlowLedgerError('Flow sidecar returned an invalid clear result.', 'UNAVAILABLE');
    return { headSeq: result.headSeq, floorSeq: result.floorSeq };
  }

  async listMembers(channelId: string): Promise<FlowMember[]> {
    return asArray(await this.invoke('listMembers', { channelId }), (member) => member as unknown as FlowMember);
  }

  async putMember(channelId: string, member: FlowMember): Promise<void> {
    await this.invoke('putMember', { channelId, member });
  }

  async removeMember(channelId: string, agentId: string): Promise<void> {
    await this.invoke('removeMember', { channelId, agentId });
  }

  async append(channelId: string, drafts: FlowAppendDraft[]): Promise<FlowAppendResult> {
    const result = (await this.invoke('append', {
      channelId,
      drafts: drafts.map((draft) => ({
        type: draft.type,
        actor: draft.actor,
        payload: draft.payload,
        ...(draft.idempotencyKey === undefined ? {} : {
          idempotencyKey: draft.idempotencyKey,
          
          payloadHash: flowPayloadHash(draft),
        }),
      })),
    })) as { events?: unknown; duplicates?: unknown; headSeq?: unknown } | null;
    if (!result || !Array.isArray(result.events) || !Array.isArray(result.duplicates) || typeof result.headSeq !== 'number')
      throw new FlowLedgerError('Flow sidecar returned an invalid append result.', 'UNAVAILABLE');
    return {
      events: result.events as FlowEvent[],
      duplicates: (result.duplicates as unknown[]).map((value) => value === true),
      headSeq: result.headSeq,
    };
  }

  async read(query: FlowReadQuery): Promise<FlowReadResult> {
    const result = (await this.invoke('read', {
      channelId: query.channelId,
      after: query.after,
      before: query.before,
      limit: query.limit,
    })) as { events?: unknown; headSeq?: unknown; floorSeq?: unknown } | null;
    if (!result || !Array.isArray(result.events) || typeof result.headSeq !== 'number' || typeof result.floorSeq !== 'number')
      throw new FlowLedgerError('Flow sidecar returned an invalid read result.', 'UNAVAILABLE');
    return {
      events: result.events as FlowEvent[],
      headSeq: result.headSeq,
      floorSeq: result.floorSeq,
    };
  }

  async getMeta<T>(channelId: string, key: string): Promise<FlowMetaRecord<T> | null> {
    const record = await this.invoke('getMeta', { channelId, key });
    if (record === null || record === undefined) return null;
    return asMetaRecord<T>(record);
  }

  async listMeta<T>(channelId: string, prefix: string): Promise<Array<FlowMetaRecord<T>>> {
    return asArray(await this.invoke('listMeta', { channelId, prefix }), (record) => asMetaRecord<T>(record));
  }

  async putMeta<T>(channelId: string, key: string, value: T, expectedVersion: number): Promise<number> {
    const result = (await this.invoke('putMeta', { channelId, key, value, expectedVersion })) as { version?: unknown } | null;
    if (!result || typeof result.version !== 'number')
      throw new FlowLedgerError('Flow sidecar returned an invalid meta version.', 'UNAVAILABLE');
    return result.version;
  }
}

function asChannel(value: unknown): FlowChannel {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new FlowLedgerError('Flow sidecar returned an invalid channel.', 'UNAVAILABLE');
  return value as FlowChannel;
}

function asMetaRecord<T>(value: unknown): FlowMetaRecord<T> {
  const record = value as { key?: unknown; value?: unknown; version?: unknown } | null;
  if (!record || typeof record.key !== 'string' || typeof record.version !== 'number')
    throw new FlowLedgerError('Flow sidecar returned an invalid metadata record.', 'UNAVAILABLE');
  return { key: record.key, value: record.value as T, version: record.version };
}

function asArray<T>(value: unknown, build: (item: unknown) => T): T[] {
  if (!Array.isArray(value))
    throw new FlowLedgerError('Flow sidecar returned an invalid list.', 'UNAVAILABLE');
  return value.map(build);
}
