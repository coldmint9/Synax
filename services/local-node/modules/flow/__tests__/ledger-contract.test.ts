import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FlowChannel, FlowMember } from '../../../../../packages/contracts/flow.js';
import { RuntimeSidecarClient } from '../../agent-runtime/sidecar/sidecar-client.js';
import { FlowLedgerError, type FlowAppendDraft, type FlowChannelDraft, type FlowLedger } from '../flow-ports.js';
import { MemoryFlowLedger } from '../memory-ledger.js';
import { SidecarFlowLedger } from '../sidecar-ledger.js';
import { RustRuntimeSupervisor, resolveRustRuntimeSidecarBinary } from '../../../infrastructure/runtime/rust-sidecar.js';














function channelId(): string {
  return `ch_${randomUUID()}`;
}

function channelInput(id: string, projectId = 'p_contract'): FlowChannelDraft {
  return { id, projectId, kind: 'container', name: `频道 ${id.slice(-4)}`, memberCap: 3 };
}

function member(agentId: string): FlowMember {
  return { agentId, name: `成员 ${agentId}`, role: '前端', hue: 210, joinedSeq: 1 };
}

function messageDraft(messageId: string, idempotencyKey?: string): FlowAppendDraft {
  return {
    type: 'message.posted',
    actor: { kind: 'user' },
    payload: { messageId, text: `内容 ${messageId}` },
    ...(idempotencyKey === undefined ? {} : { idempotencyKey }),
  };
}

async function expectLedgerError(run: Promise<unknown>, code: FlowLedgerError['code']): Promise<void> {
  const outcome = await run.then(() => undefined, (error: unknown) => error);
  expect(outcome, `expected ${code}, resolved instead`).toBeInstanceOf(FlowLedgerError);
  expect((outcome as FlowLedgerError).code).toBe(code);
}

interface Harness {
  create(): Promise<FlowLedger>;
  close(): Promise<void>;
}

let sidecar: Harness | undefined;
let sidecarSkipReason = '';





async function bootSidecar(): Promise<void> {
  let binary: string;
  try {
    binary = resolveRustRuntimeSidecarBinary();
  } catch (error) {
    sidecarSkipReason = `no sidecar binary (${error instanceof Error ? error.message : String(error)})`;
    return;
  }
  const dataRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'synax-flow-ledger-'));
  const supervisor = new RustRuntimeSupervisor({ dataRoot, binaryPath: binary, startTimeoutMs: 30_000 });
  try {
    await supervisor.start();
  } catch (error) {
    sidecarSkipReason = `the sidecar did not start (${error instanceof Error ? error.message : String(error)})`;
    await fs.rm(dataRoot, { recursive: true, force: true }).catch(() => {});
    return;
  }
  const client = new RuntimeSidecarClient({ socketPath: supervisor.socketPath, token: supervisor.token });
  try {
    const ready = await client.connect();
    if (!ready.capabilities.includes('flow')) {
      sidecarSkipReason = 'the sidecar binary predates the flow capability; rebuild it';
      client.close();
      await supervisor.stop();
      await fs.rm(dataRoot, { recursive: true, force: true }).catch(() => {});
      return;
    }
  } catch (error) {
    sidecarSkipReason = `the sidecar handshake failed (${error instanceof Error ? error.message : String(error)})`;
    client.close();
    await supervisor.stop();
    await fs.rm(dataRoot, { recursive: true, force: true }).catch(() => {});
    return;
  }
  sidecar = {
    create: async () => new SidecarFlowLedger({ client }),
    close: async () => {
      client.close();
      await supervisor.stop();
      await fs.rm(dataRoot, { recursive: true, force: true }).catch(() => {});
    },
  };
}

await bootSidecar();
if (!sidecar) console.warn(`[flow] Rust sidecar ledger contract skipped: ${sidecarSkipReason}`);

afterAll(async () => {
  await sidecar?.close();
});


function contract(name: string, make: (() => Promise<FlowLedger>) | undefined, skipNote = ''): void {
  const register = make ? it : it.skip;
  describe(`FlowLedger contract — ${name}${make ? '' : ` (skipped: ${skipNote})`}`, () => {
    let ledger: FlowLedger;
    beforeAll(async () => {
      if (make) ledger = await make();
    });

    register('creates a channel with no events and reads it back', async () => {
      const id = channelId();
      const channel = await ledger.createChannel({ channel: channelInput(id), members: [member('ag_a')] });
      expect(channel.id).toBe(id);
      expect(channel.projectId).toBe('p_contract');
      expect(channel.kind).toBe('container');
      expect(channel.memberCap).toBe(3);
      expect(channel.headSeq).toBe(0);
      expect(channel.createdAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
      expect(await ledger.getChannel(id)).toEqual(channel);
    });

    register('creates a channel with no default workspace', async () => {
      
      
      const id = channelId();
      const channel = await ledger.createChannel({ channel: channelInput(id, ''), members: [member('ag_dm')] });
      expect(channel.projectId).toBe('');
      expect(await ledger.getChannel(id)).toEqual(channel);
      
      expect((await ledger.listChannels()).map((item) => item.id)).toContain(id);
      expect((await ledger.listChannels('p_contract')).map((item) => item.id)).not.toContain(id);
    });

    register('treats a repeated create as a read of the existing channel', async () => {
      const id = channelId();
      const input = channelInput(id);
      const first = await ledger.createChannel({ channel: input, members: [member('ag_a')] });
      const again = await ledger.createChannel({ channel: input, members: [member('ag_b')] });
      expect(again).toEqual(first);
      
      expect((await ledger.listMembers(id)).map((item) => item.agentId)).toEqual(['ag_a']);
    });

    register('lists only the channels of the requested project', async () => {
      const projectId = `p_${randomUUID()}`;
      const mine = channelId();
      const other = channelId();
      await ledger.createChannel({ channel: channelInput(mine, projectId), members: [] });
      await ledger.createChannel({ channel: channelInput(other, `${projectId}_other`), members: [] });
      const listed = await ledger.listChannels(projectId);
      expect(listed.map((channel) => channel.id)).toEqual([mine]);
      expect(await ledger.listChannels(`p_none_${randomUUID()}`)).toEqual([]);
    });

    register('patches the channel name and member cap', async () => {
      const id = channelId();
      await ledger.createChannel({ channel: channelInput(id), members: [] });
      const patched = await ledger.patchChannel(id, { name: '改名后', memberCap: 5 });
      expect(patched.name).toBe('改名后');
      expect(patched.memberCap).toBe(5);
      expect(await ledger.getChannel(id)).toMatchObject({ name: '改名后', memberCap: 5 });
      
      expect((await ledger.patchChannel(id, {})).name).toBe('改名后');
    });

    register('puts, lists and removes members', async () => {
      const id = channelId();
      await ledger.createChannel({ channel: channelInput(id), members: [member('ag_a')] });
      await ledger.putMember(id, member('ag_b'));
      const members = await ledger.listMembers(id);
      expect(members.map((item) => item.agentId).sort()).toEqual(['ag_a', 'ag_b']);
      expect(members[0]).toMatchObject({ name: expect.any(String), role: '前端', hue: 210 });
      await ledger.removeMember(id, 'ag_b');
      
      await ledger.removeMember(id, 'ag_b');
      expect((await ledger.listMembers(id)).map((item) => item.agentId)).toEqual(['ag_a']);
    });

    register('deletes a channel with its history and metadata', async () => {
      const projectId = `p_${randomUUID()}`;
      const id = channelId();
      await ledger.createChannel({ channel: channelInput(id, projectId), members: [member('ag_a')] });
      await ledger.append(id, [messageDraft('m1', 'msg:m1')]);
      await ledger.putMeta(id, 'thread:t1', { title: '要办的事' }, 0);

      await ledger.deleteChannel(id);

      await expectLedgerError(ledger.getChannel(id), 'NOT_FOUND');
      await expectLedgerError(ledger.read({ channelId: id }), 'NOT_FOUND');
      await expectLedgerError(ledger.getMeta(id, 'thread:t1'), 'NOT_FOUND');
      expect(await ledger.listChannels(projectId)).toEqual([]);
      
      await expectLedgerError(ledger.deleteChannel(id), 'NOT_FOUND');
    });

    register('assigns monotonic sequence numbers and keeps the head on the channel', async () => {
      const id = channelId();
      await ledger.createChannel({ channel: channelInput(id), members: [] });
      const outcome = await ledger.append(id, [
        messageDraft('m1', 'msg:m1'),
        { type: 'route.decided', actor: { kind: 'system' }, payload: { messageIds: ['m1'], action: 'new_thread', label: '阿澈 接手' } },
      ]);
      expect(outcome.headSeq).toBe(2);
      expect(outcome.duplicates).toEqual([false, false]);
      expect(outcome.events.map((event) => event.seq)).toEqual([1, 2]);
      expect(outcome.events[0]).toMatchObject({ channelId: id, type: 'message.posted', actor: { kind: 'user' } });
      expect(outcome.events[1]).toMatchObject({ type: 'route.decided', actor: { kind: 'system' } });
      expect((await ledger.getChannel(id)).headSeq).toBe(2);

      const page = await ledger.read({ channelId: id });
      expect(page.headSeq).toBe(2);
      expect(page.floorSeq).toBe(1);
      expect(page.events.map((event) => event.seq)).toEqual([1, 2]);
    });

    register('returns the original event for a repeated idempotency key', async () => {
      const id = channelId();
      await ledger.createChannel({ channel: channelInput(id), members: [] });
      const first = await ledger.append(id, [messageDraft('m1', 'msg:m1')]);
      const replay = await ledger.append(id, [messageDraft('m1', 'msg:m1')]);
      expect(replay.duplicates).toEqual([true]);
      expect(replay.headSeq).toBe(1);
      expect(replay.events[0]).toEqual(first.events[0]);
      await expectLedgerError(
        ledger.append(id, [messageDraft('m2', 'msg:m1')]),
        'IDEMPOTENCY_CONFLICT',
      );
      expect((await ledger.getChannel(id)).headSeq).toBe(1);
    });

    register('appends a batch atomically or not at all', async () => {
      const id = channelId();
      await ledger.createChannel({ channel: channelInput(id), members: [] });
      await ledger.append(id, [messageDraft('m1', 'msg:m1')]);
      await expectLedgerError(
        ledger.append(id, [messageDraft('m2', 'msg:m2'), messageDraft('other', 'msg:m1')]),
        'IDEMPOTENCY_CONFLICT',
      );
      const page = await ledger.read({ channelId: id });
      expect(page.headSeq).toBe(1);
      expect(page.events.map((event) => event.seq)).toEqual([1]);
    });

    register('pages by after, before and limit', async () => {
      const id = channelId();
      await ledger.createChannel({ channel: channelInput(id), members: [] });
      await ledger.append(id, Array.from({ length: 8 }, (_, index) => messageDraft(`m${index + 1}`)));

      const forward = await ledger.read({ channelId: id, after: 3, limit: 2 });
      expect(forward.events.map((event) => event.seq)).toEqual([4, 5]);
      expect(forward.headSeq).toBe(8);

      const backward = await ledger.read({ channelId: id, before: 6, limit: 2 });
      expect(backward.events.map((event) => event.seq)).toEqual([4, 5]);

      expect((await ledger.read({ channelId: id, after: 100 })).events).toEqual([]);
      expect((await ledger.read({ channelId: id, before: 0 })).events).toEqual([]);
      expect((await ledger.read({ channelId: id, limit: 3 })).events.map((event) => event.seq)).toEqual([1, 2, 3]);
    });

    register('defaults the read page to 50 events', async () => {
      const id = channelId();
      await ledger.createChannel({ channel: channelInput(id), members: [] });
      await ledger.append(id, Array.from({ length: 55 }, (_, index) => messageDraft(`b${index + 1}`)));
      const page = await ledger.read({ channelId: id });
      expect(page.events).toHaveLength(50);
      expect(page.events[0].seq).toBe(1);
      expect(page.headSeq).toBe(55);
      
      expect((await ledger.read({ channelId: id, limit: 500 })).events).toHaveLength(55);
    });

    register('compare-and-sets metadata by version', async () => {
      const id = channelId();
      await ledger.createChannel({ channel: channelInput(id), members: [] });
      expect(await ledger.getMeta(id, 'thread:t1')).toBeNull();
      expect(await ledger.putMeta(id, 'thread:t1', { title: '第一版' }, 0)).toBe(1);
      
      await expectLedgerError(ledger.putMeta(id, 'thread:t1', { title: '重复' }, 0), 'VERSION_CONFLICT');
      expect(await ledger.putMeta(id, 'thread:t1', { title: '第二版' }, 1)).toBe(2);
      await ledger.putMeta(id, 'mailbox:ag_a', { through: 3 }, 0);
      await ledger.putMeta(id, 'thread:t2', { title: '另一件事' }, 0);

      const record = await ledger.getMeta<{ title: string }>(id, 'thread:t1');
      expect(record).toEqual({ key: 'thread:t1', value: { title: '第二版' }, version: 2 });

      const threads = await ledger.listMeta<{ title: string }>(id, 'thread:');
      expect(threads.map((item) => item.key)).toEqual(['thread:t1', 'thread:t2']);
      expect(threads.map((item) => item.version)).toEqual([2, 1]);
      expect((await ledger.listMeta(id, 'nothing:')).length).toBe(0);
    });

    register('reports NOT_FOUND for a channel it never created', async () => {
      const id = channelId();
      await expectLedgerError(ledger.getChannel(id), 'NOT_FOUND');
      await expectLedgerError(ledger.append(id, [messageDraft('m1')]), 'NOT_FOUND');
      await expectLedgerError(ledger.read({ channelId: id }), 'NOT_FOUND');
      await expectLedgerError(ledger.getMeta(id, 'thread:t'), 'NOT_FOUND');
      await expectLedgerError(ledger.putMeta(id, 'thread:t', {}, 0), 'NOT_FOUND');
      await expectLedgerError(ledger.listMembers(id), 'NOT_FOUND');
      await expectLedgerError(ledger.patchChannel(id, { name: 'x' }), 'NOT_FOUND');
    });

    register('clears the history but keeps the channel, its members and its metadata', async () => {
      const id = channelId();
      await ledger.createChannel({ channel: channelInput(id), members: [member('ag_a')] });
      await ledger.append(id, [messageDraft('m1', 'msg:m1'), messageDraft('m2', 'msg:m2')]);
      await ledger.putMeta(id, 'read', { seq: 2 }, 0);

      const cleared = await ledger.clearChannelHistory(id);
      
      expect(cleared).toEqual({ headSeq: 3, floorSeq: 4 });

      const page = await ledger.read({ channelId: id });
      expect(page.events).toEqual([]);
      expect(page.headSeq).toBe(3);
      expect(page.floorSeq).toBe(4);

      
      expect(await ledger.getChannel(id)).toMatchObject({ id, kind: 'container', headSeq: 3 });
      expect((await ledger.listMembers(id)).map((item) => item.agentId)).toEqual(['ag_a']);
      expect((await ledger.getMeta(id, 'read'))?.value).toEqual({ seq: 2 });

      
      expect((await ledger.read({ channelId: id, after: 2 })).events).toEqual([]);
      expect((await ledger.read({ channelId: id, before: 4, limit: 50 })).events).toEqual([]);

      
      const next = await ledger.append(id, [messageDraft('m3')]);
      expect(next.events[0]!.seq).toBe(4);
      expect((await ledger.read({ channelId: id })).events.map((event) => event.seq)).toEqual([4]);

      
      
      const replay = await ledger.append(id, [messageDraft('m1', 'msg:m1')]);
      expect(replay.duplicates).toEqual([false]);
    });

    register('reports a clear of an unknown channel as not found', async () => {
      await expectLedgerError(ledger.clearChannelHistory(channelId()), 'NOT_FOUND');
    });
  });
}

contract('memory', async () => new MemoryFlowLedger());
contract('rust sidecar', sidecar ? async () => (sidecar as Harness).create() : undefined, sidecarSkipReason);
