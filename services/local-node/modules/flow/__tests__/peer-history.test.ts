import { describe, expect, it } from "vitest";
import { MemoryFlowLedger } from "../memory-ledger.js";
import { FlowPeerHistory } from "../peer-history.js";

describe("Flow peer history", () => {
  it("pages through equal timestamps across containers and clears receipts only on the chosen direct", async () => {
    const ledger = new MemoryFlowLedger(() => "2024-04-01T10:00:00.000Z");
    const members = ["a", "b"].map(agentId => ({ agentId, name: agentId, hue: 5, joinedSeq: 0, role: "" }));
    for (const member of members) await ledger.createChannel({
      channel: { id: member.agentId, kind: "direct", name: member.name, projectId: "p", memberCap: 1 }, members: [member],
    });
    for (const id of ["pair", "pair_2"]) {
      await ledger.createChannel({ channel: { id, kind: "container", projectId: "p", memberCap: 2, name: id, settings: { budget: 60 } }, members });
      await ledger.append(id, Array.from({ length: 30 }, (_, i) => ({
        type: "message.posted", actor: { kind: "agent", agentId: "a" }, idempotencyKey: `peer:${i}`,
        payload: { messageId: `m${i}`, text: String(i), hop: 1, peer: { kind: "inform", to: "b", correlationId: String(i) } },
      })));
    }
    const history = new FlowPeerHistory(ledger);
    const page = await history.page("a", "b");
    expect(page.rows).toHaveLength(50);
    expect(page.next).toBeTruthy();
    const previous = await history.page("a", "b", page.next);
    expect(previous.rows).toHaveLength(10);
    expect(previous.next).toBeUndefined();
    expect(new Set([...previous.rows, ...page.rows].map(row => `${row.channelId}:${row.seq}`)).size).toBe(60);
    await history.clearReceipts("a");
    expect((await history.page("a")).rows).toHaveLength(0);
    expect((await history.page("b")).rows).toHaveLength(50);
  });
});
