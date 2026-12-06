import {
  compareFlowPeers, flowPeerCursor, isCollaborationFlowChannelKind,
  type FlowEvent, type FlowPeerReceipt, type FlowPeerMessage, type FlowPeerPage,
} from "../../../../packages/contracts/flow.js";
import { FlowLedgerError, type FlowLedger } from "./flow-ports.js";

export function peerReceipt(event: FlowEvent): FlowPeerReceipt | undefined {
  if (event.type !== "message.posted" || event.actor.kind !== "agent" || !event.payload.peer) return;
  return { channelId: event.channelId, seq: event.seq, at: event.at, from: event.actor.agentId, to: event.payload.peer.to };
}

type ContainerIndex = {
  through: number;
  members: Map<string, FlowPeerReceipt[]>;
  pairs: Map<string, FlowPeerReceipt[]>;
  loading?: Promise<void>;
};

const pairKey = (a: string, b: string) => JSON.stringify([a, b].sort());
const PAGE_SIZE = 50;
const CLEAR_KEY = "peer-receipts-cleared-at";

function beforeIndex(rows: readonly FlowPeerReceipt[], cursor: string): number {
  let low = 0;
  let high = rows.length;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if (flowPeerCursor(rows[middle]) < cursor) low = middle + 1;
    else high = middle;
  }
  return low;
}

function remember(index: Map<string, FlowPeerReceipt[]>, key: string, receipt: FlowPeerReceipt) {
  const list = index.get(key);
  if (!list) index.set(key, [receipt]);
  else if (compareFlowPeers(list[list.length - 1], receipt) <= 0) list.push(receipt);
  else list.splice(beforeIndex(list, flowPeerCursor(receipt)), 0, receipt);
}


export class FlowPeerHistory {
  private readonly containers = new Map<string, ContainerIndex>();
  constructor(private readonly ledger: FlowLedger) {}

  private async index(channelId: string, head: number) {
    let index = this.containers.get(channelId);
    if (!index) {
      index = { through: 0, members: new Map(), pairs: new Map() };
      this.containers.set(channelId, index);
    }
    const current = index;
    while (current.through < head) {
      current.loading ??= this.ledger.read({ channelId, after: current.through, limit: 200 }).then(page => {
        for (const event of page.events) {
          const row = peerReceipt(event);
          if (!row) continue;
          remember(current.members, row.from, row);
          remember(current.members, row.to, row);
          remember(current.pairs, pairKey(row.from, row.to), row);
        }
        current.through = page.events.at(-1)?.seq ?? page.headSeq;
      }).finally(() => { current.loading = undefined; });
      await current.loading;
    }
    return current;
  }

  async clearReceipts(directId: string) {
    const current = await this.ledger.getMeta(directId, CLEAR_KEY);
    await this.ledger.putMeta(directId, CLEAR_KEY, new Date().toISOString(), current?.version ?? 0);
  }

  forgetContainer(channelId: string) {
    this.containers.delete(channelId);
  }

  async page(directId: string, peer?: string, before?: string): Promise<FlowPeerPage | FlowPeerPage<FlowPeerMessage>> {
    const channel = await this.ledger.getChannel(directId);
    if (channel.kind !== "direct") throw new FlowLedgerError("只能从 Bot 单聊查看通信记录。", "VALIDATION");
    const [owner] = await this.ledger.listMembers(directId);
    if (!owner) return { rows: [] };
    const cleared = peer ? null : await this.ledger.getMeta<string>(directId, CLEAR_KEY);
    const candidates: FlowPeerReceipt[] = [];
    const channels = await this.ledger.listChannels();
    for (const container of channels) {
      if (!isCollaborationFlowChannelKind(container.kind)) continue;
      const members = await this.ledger.listMembers(container.id);
      if (!members.some(m => m.agentId === owner.agentId)) continue;
      const index = await this.index(container.id, container.headSeq);
      const rows = peer ? index.pairs.get(pairKey(owner.agentId, peer)) : index.members.get(owner.agentId);
      if (!rows) continue;
      const end = before ? beforeIndex(rows, before) : rows.length;
      const start = Math.max(cleared ? beforeIndex(rows, cleared.value + "~") : 0, end - PAGE_SIZE - 1);
      candidates.push(...rows.slice(start, end));
    }
    candidates.sort(compareFlowPeers);
    const rows = candidates.slice(-PAGE_SIZE);
    const next = candidates.length > PAGE_SIZE ? flowPeerCursor(rows[0]) : undefined;
    if (!peer) return { rows, next };
    const sources = new Map<string, FlowPeerReceipt[]>();
    for (const row of rows) remember(sources, row.channelId, row);
    const pages = await Promise.all([...sources].map(([id, positions]) => this.bodies(id, positions)));
    return { rows: pages.flat().sort(compareFlowPeers), next };
  }

  private async bodies(channelId: string, positions: FlowPeerReceipt[]): Promise<FlowPeerMessage[]> {
    const wanted = new Map(positions.map(row => [row.seq, row]));
    const seqs = [...wanted.keys()].sort((a, b) => a - b);
    const last = seqs[seqs.length - 1];
    const messages: FlowPeerMessage[] = [];
    let index = 0;
    while (index < seqs.length) {
      const first = seqs[index];
      const page = await this.ledger.read({ channelId, after: first - 1, limit: Math.min(last - first + 1, 100) });
      if (!page.events.length) break;
      for (const event of page.events) {
        const row = wanted.get(event.seq);
        if (row && event.type === "message.posted" && event.actor.kind === "agent"
          && event.actor.agentId === row.from && event.payload.peer?.to === row.to) {
          messages.push({ ...row, text: event.payload.text });
        }
      }
      const through = page.events[page.events.length - 1].seq;
      while (index < seqs.length && seqs[index] <= through) index++;
    }
    return messages;
  }
}
