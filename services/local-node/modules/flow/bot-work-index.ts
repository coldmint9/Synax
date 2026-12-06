
export class FlowBotWorkIndex {
  private readonly channels = new Map<string, Map<string, string>>();
  private readonly counts = new Map<string, number>();
  private readonly listeners = new Set<(agentId: string, busy: boolean) => void>();

  snapshot(): string[] {
    return [...this.counts.keys()];
  }

  subscribe(listener: (agentId: string, busy: boolean) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  set(channelId: string, key: string, agentId: string | undefined): boolean {
    let slots = this.channels.get(channelId);
    const previous = slots?.get(key);
    if (previous === agentId) return false;

    if (agentId !== undefined) {
      if (!slots) this.channels.set(channelId, (slots = new Map()));
      slots.set(key, agentId);
    } else if (slots) {
      slots.delete(key);
      if (!slots.size) this.channels.delete(channelId);
    }

    if (previous !== undefined) this.updateCount(previous, -1);
    if (agentId !== undefined) this.updateCount(agentId, 1);
    return true;
  }

  removeChannel(channelId: string): void {
    for (const key of this.channels.get(channelId)?.keys() ?? []) {
      this.set(channelId, key, undefined);
    }
  }

  private updateCount(agentId: string, delta: 1 | -1): void {
    const prior = this.counts.get(agentId) ?? 0;
    const next = prior + delta;
    if (next) this.counts.set(agentId, next);
    else this.counts.delete(agentId);
    if (!prior || !next) {
      for (const listener of this.listeners) listener(agentId, next > 0);
    }
  }
}
