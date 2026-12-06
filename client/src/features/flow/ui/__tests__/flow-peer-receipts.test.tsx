import { act, fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { FlowPeerReceipt } from "../../../../../../packages/contracts/flow";
import { flowApi } from "../../../../adapters/transport/flow";
import { useShellStore } from "../../../../shared/state/shellStore";
import { emptyChannelState } from "../../data/flow-reducers";
import { mergePeerReceipts } from "../../data/flow-peer-history";
import { useFlowStore } from "../../data/flow-store";
import { buildStreamItems } from "../ChatStream";
import { PeerConversation } from "../PeerConversation";

vi.mock("virtua", () => ({
  VList: ({ data, children }: { data: unknown[]; children: (item: unknown) => React.ReactNode }) => data.map(children),
}));

const receipt = (from: string, to: string, seq: number): FlowPeerReceipt => ({
  channelId: "container", seq, at: new Date(1_000 * seq).toISOString(), from, to,
});

describe("FlowBot peer conversations", () => {
  it("keeps receipts in time order, counts distinct peers, and deduplicates replay independently of the direct cursor", () => {
    const first = receipt("a", "b", 1);
    const rows = [first, receipt("a", "c", 2), receipt("a", "c", 3), receipt("b", "a", 5)];
    const initial = mergePeerReceipts(emptyChannelState("direct"), { rows }, "initial");
    const replay = mergePeerReceipts(initial, { rows: [first] }, "live");
    expect(replay.lastSeq).toBe(0);
    const items = buildStreamItems([{
      channelId: "direct", seq: 1, at: new Date(4000).toISOString(), actor: { kind: "agent", agentId: "a" },
      type: "message.posted", payload: { messageId: "public", text: "已通知两位同事" },
    }], [], [], replay.peerReceipts, "a", "direct");
    expect(items).toMatchObject([
      { kind: "peers", direction: "sent", peers: ["b", "c"] },
      { kind: "event", key: "e1" },
      { kind: "peers", direction: "received", peers: ["b"] },
    ]);
  });

  it("reads earlier pages and incorporates a live reply in the open pair", async () => {
    const channelId = "direct";
    useShellStore.setState(s => ({ preferences: { ...s.preferences, locale: "zh" } }));
    useFlowStore.getState().reset();
    useFlowStore.getState().setChannel(channelId, emptyChannelState(channelId));
    const first = { ...receipt("a", "b", 2), text: "问题" };
    const reply = { ...receipt("b", "a", 3), text: "答复" };
    const read = vi.spyOn(flowApi, "peerConversation")
      .mockResolvedValueOnce({ rows: [first], next: "older" })
      .mockResolvedValueOnce({ rows: [{ ...receipt("b", "a", 1), text: "更早的通知" }] })
      .mockResolvedValueOnce({ rows: [first, reply] });
    const back = vi.fn();
    try {
      render(<PeerConversation channelId={channelId} ownerId="a" peerId="b" back={back} />);
      await screen.findByText("问题");
      fireEvent.click(screen.getByRole("button", { name: "查看更早消息" }));
      await screen.findByText("更早的通知");
      expect(read).toHaveBeenCalledWith(channelId, "b", "older");
      act(() => useFlowStore.getState().updateChannel(channelId, s => mergePeerReceipts(s, { rows: [reply] }, "live")));
      await screen.findByText("答复");
      expect(screen.getAllByRole("article").map(row => row.querySelector(".flow-md")?.textContent)).toEqual(["更早的通知", "问题", "答复"]);
      fireEvent.click(screen.getByRole("button", { name: "返回" }));
      expect(back).toHaveBeenCalledOnce();
    } finally { read.mockRestore(); }
  });
});
