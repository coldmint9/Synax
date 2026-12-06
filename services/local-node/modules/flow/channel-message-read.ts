import { FlowLedgerError, type FlowLedger } from "./flow-ports.js";

export const FLOW_MESSAGE_BODY_PAGE = 1_200;

export async function readFlowMessage(
  ledger: FlowLedger,
  channelId: string,
  args: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const { seq, messageId, bodyOffset = 0 } = args;
  if (typeof seq !== "number" || !Number.isSafeInteger(seq) || seq < 1 ||
    typeof messageId !== "string" || !messageId.trim() || messageId.length > 128 ||
    typeof bodyOffset !== "number" || !Number.isSafeInteger(bodyOffset) || bodyOffset < 0) {
    throw new FlowLedgerError("需要有效的 seq、messageId 和 bodyOffset。", "VALIDATION");
  }
  const event = await readFlowMessageEvent(ledger, channelId, seq, messageId);
  const { text, detail } = event.payload;
  const message = Array.from(text);
  const body = Array.from(detail?.body ?? "");
  if (bodyOffset > body.length) {
    throw new FlowLedgerError("bodyOffset 超出卡片正文。", "VALIDATION");
  }
  const bodyEnd = Math.min(body.length, bodyOffset + FLOW_MESSAGE_BODY_PAGE);
  return {
    channelId, seq, messageId, at: event.at, actor: event.actor, dataOnly: true,
    text: message.slice(0, 800).join(""),
    textTruncated: message.length > 800,
    ...(detail ? { detail: {
      title: detail.title,
      body: body.slice(bodyOffset, bodyEnd).join(""),
      bodyOffset,
      nextBodyOffset: bodyEnd < body.length ? bodyEnd : null,
    } } : {}),
  };
}

export async function readFlowMessageEvent(ledger: FlowLedger, channelId: string, seq: number, messageId: string) {
  const page = await ledger.read({ channelId, after: seq - 1, limit: 1 }).catch((error: unknown) => {
    if (error instanceof FlowLedgerError && error.code === "NOT_FOUND") throw error;
    throw new FlowLedgerError("暂时无法读取频道消息。", "UNAVAILABLE");
  });
  const event = page.events[0];
  if (!event || event.type !== "message.posted" || event.channelId !== channelId ||
    event.seq !== seq || event.payload.messageId !== messageId) {
    throw new FlowLedgerError("当前频道中找不到这条消息。", "NOT_FOUND");
  }
  return event;
}
