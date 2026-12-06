import { describe, expect, it, vi } from "vitest";
import { FLOW_MESSAGE_BODY_PAGE, readFlowMessage } from "../channel-message-read.js";
import { MemoryFlowLedger } from "../memory-ledger.js";

async function ledgerWithMessages() {
  const ledger = new MemoryFlowLedger();
  const body = `1. 确认服务健康\n2. 核对发布清单\n${"🧭".repeat(FLOW_MESSAGE_BODY_PAGE * 2)}`;
  for (const channel of ["one", "two"]) {
    await ledger.createChannel({ channel: { id: channel, kind: "container", projectId: "p", name: channel, memberCap: 5 }, members: [] });
    await ledger.append(channel, [{
      type: "message.posted", actor: { kind: "user" },
      payload: { messageId: `message-${channel}`, text: `${channel}`.repeat(500), detail: { title: "发布检查", body } },
    }]);
  }
  return { ledger, body };
}

describe("readFlowMessage", () => {
  it("reads the exact card with source identifiers and pages long Unicode text", async () => {
    const { ledger, body } = await ledgerWithMessages();
    const first = await readFlowMessage(ledger, "one", { seq: 1, messageId: "message-one" });
    expect(first).toMatchObject({ channelId: "one", seq: 1, messageId: "message-one", dataOnly: true, textTruncated: true });
    const card = first.detail as { body: string; nextBodyOffset: number };
    expect(card.body.split("\n")[1]).toBe("2. 核对发布清单");
    expect(card.nextBodyOffset).toBe(FLOW_MESSAGE_BODY_PAGE);
    const second = await readFlowMessage(ledger, "one", { seq: 1, messageId: "message-one", bodyOffset: card.nextBodyOffset });
    expect(second.detail).toMatchObject({ body: "🧭".repeat(FLOW_MESSAGE_BODY_PAGE), nextBodyOffset: FLOW_MESSAGE_BODY_PAGE * 2 });
    const last = await readFlowMessage(ledger, "one", { seq: 1, messageId: "message-one", bodyOffset: FLOW_MESSAGE_BODY_PAGE * 2 });
    expect(last.detail).toMatchObject({ body: Array.from(body).slice(FLOW_MESSAGE_BODY_PAGE * 2).join(""), nextBodyOffset: null });
  });

  it("rejects mismatched ids, sequences, or channels", async () => {
    const { ledger } = await ledgerWithMessages();
    await expect(readFlowMessage(ledger, "one", { seq: 1, messageId: "message-two", channelId: "two" }))
      .rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(readFlowMessage(ledger, "one", { seq: 2, messageId: "message-one" }))
      .rejects.toMatchObject({ code: "NOT_FOUND" });
    const foreign = await ledger.read({ channelId: "two" });
    vi.spyOn(ledger, "read").mockResolvedValue(foreign);
    await expect(readFlowMessage(ledger, "one", { seq: 1, messageId: "message-two" }))
      .rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("rejects invalid pagination and reports unavailable without returning card data", async () => {
    const { ledger } = await ledgerWithMessages();
    for (const args of [
      { seq: 0, messageId: "message-one" },
      { seq: Number.MAX_SAFE_INTEGER + 1, messageId: "message-one" },
      { seq: 1, messageId: "" },
      { seq: 1, messageId: "message-one", bodyOffset: -1 },
      { seq: 1, messageId: "message-one", bodyOffset: 10_000 },
    ]) await expect(readFlowMessage(ledger, "one", args)).rejects.toMatchObject({ code: "VALIDATION" });
    vi.spyOn(ledger, "read").mockRejectedValue(new Error("ledger unavailable"));
    await expect(readFlowMessage(ledger, "one", { seq: 1, messageId: "message-one" }))
      .rejects.toMatchObject({ code: "UNAVAILABLE" });
  });
});
