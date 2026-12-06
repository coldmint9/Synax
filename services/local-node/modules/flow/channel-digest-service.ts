









import { flowChannelSettings, type FlowChannel } from "../../../../packages/contracts/flow.js";
import type { FlowDigestModel } from "./channel-digest-model-adapter.js";
import {
  FLOW_CHANNEL_DIGEST_KEY,
  FLOW_DIGEST_FOLD_MAX_EVENTS,
  digestBoundary,
  extractDigest,
  readChannelDigest,
  renderDigest,
  selectFoldWindow,
  type FlowChannelDigest,
  type FlowChannelDigestItems,
} from "./channel-digest-policy.js";
import type { FlowThreadRepository } from "./thread-repository.js";

export interface FlowChannelDigestDeps {
  repo: FlowThreadRepository;
  
  model: FlowDigestModel | null;
  now?: () => string;
  onError?: (scope: string, error: unknown) => void;
}

export class FlowChannelDigestService {
  private readonly running = new Map<string, Promise<void>>();
  
  private readonly checkedHead = new Map<string, number>();

  constructor(private readonly deps: FlowChannelDigestDeps) {}

  
  sweep(channels: readonly FlowChannel[]): Promise<void> {
    return Promise.all(channels.map((channel) => this.refresh(channel))).then(() => undefined);
  }

  
  async idle(): Promise<void> {
    await Promise.all([...this.running.values()]);
  }

  needsRefresh(channel: FlowChannel): boolean {
    return this.checkedHead.get(channel.id) !== channel.headSeq;
  }

  refresh(channel: FlowChannel): Promise<void> {
    const pending = this.running.get(channel.id);
    if (pending) return pending;
    if (!this.needsRefresh(channel)) return Promise.resolve();
    const run = this.fold(channel)
      .then((head) => { this.checkedHead.set(channel.id, head); })
      .catch((error) => this.deps.onError?.(`digest ${channel.id}`, error))
      .finally(() => { this.running.delete(channel.id); });
    this.running.set(channel.id, run);
    return run;
  }

  
  private async fold(channel: FlowChannel): Promise<number> {
    const { repo } = this.deps;
    const ledger = repo.ledger;
    const [record, tail, members] = await Promise.all([
      ledger.getMeta<unknown>(channel.id, FLOW_CHANNEL_DIGEST_KEY),
      ledger.read({ channelId: channel.id, before: Number.MAX_SAFE_INTEGER, limit: FLOW_DIGEST_FOLD_MAX_EVENTS }),
      ledger.listMembers(channel.id),
    ]);
    const previous = readChannelDigest(record?.value);
    const boundary = digestBoundary(tail.events);
    const throughSeq = previous?.throughSeq ?? 0;
    if (boundary <= throughSeq + 1) return tail.headSeq;
    const candidates = await ledger.read({ channelId: channel.id, after: throughSeq, before: boundary, limit: FLOW_DIGEST_FOLD_MAX_EVENTS });
    const window = selectFoldWindow(candidates.events, members);
    if (!window) return tail.headSeq;

    let items: FlowChannelDigestItems;
    let source: FlowChannelDigest["source"] = "model";
    try {
      if (!this.deps.model) throw new Error("no digest model");
      items = await this.deps.model.fold({
        projectId: channel.projectId,
        channel: {
          id: channel.id,
          name: channel.name,
          ...(channel.charter ? { charter: channel.charter } : {}),
          ...(flowChannelSettings(channel).routerModel ? { routerModel: flowChannelSettings(channel).routerModel } : {}),
        },
        previous: previous?.items ?? null,
        lines: window.lines,
      });
    } catch (error) {
      if (this.deps.model) this.deps.onError?.(`digest model ${channel.id}`, error);
      items = extractDigest(previous?.items ?? null, window.events);
      source = "extract";
    }
    const rendered = renderDigest(items);
    const next: FlowChannelDigest = {
      version: 1,
      throughSeq: window.throughSeq,
      text: rendered.text,
      items: rendered.items,
      source,
      at: this.deps.now?.() ?? new Date().toISOString(),
    };
    await repo.mutate<unknown>(channel.id, FLOW_CHANNEL_DIGEST_KEY, (current) => {
      const stored = readChannelDigest(current);
      return stored && stored.throughSeq >= next.throughSeq ? undefined : next;
    });
    
    return window.throughSeq < boundary - 1 ? -1 : tail.headSeq;
  }
}
