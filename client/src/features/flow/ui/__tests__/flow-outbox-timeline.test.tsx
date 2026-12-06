







import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { t } from "../../../../shared/lib/i18n";
import { useShellStore } from "../../../../shared/state/shellStore";
import { emptyChannelState } from "../../data/flow-reducers";
import { useFlowStore } from "../../data/flow-store";
import type { FlowMember, FlowOutboxItem, FlowRowEvent } from "../../data/flow-types";
import { buildStreamItems, ChatStream, type StreamItem } from "../ChatStream";
import { FlowActionsContext, type FlowActions } from "../flow-actions";

vi.mock("virtua", () => ({
  Virtualizer: ({ data, children }: { data: unknown[]; children: (item: unknown) => React.ReactNode }) => data.map(children),
}));


const at = (hour: number, minute = 0, day = 16) => new Date(2026, 10, day, hour, minute, 0, 0).toISOString();
const ms = (hour: number, minute = 0, day = 16) => new Date(2026, 10, day, hour, minute, 0, 0).getTime();

const member: FlowMember = { agentId: "a1", name: "阿澄", role: "前端", hue: 262, joinedSeq: 0 };

function userMessage(hour: number, seq: number, day = 16): FlowRowEvent {
  return {
    seq,
    channelId: "c1",
    type: "message.posted",
    at: at(hour, 0, day),
    actor: { kind: "user" },
    payload: { messageId: `m${seq}`, text: `第 ${seq} 条` },
  } as FlowRowEvent;
}

function outboxItem(over: Partial<FlowOutboxItem> = {}): FlowOutboxItem {
  return {
    clientMessageId: "cm1",
    channelId: "c1",
    text: "没发出去",
    createdAt: ms(10, 30),
    attempts: 1,
    status: "failed",
    ...over,
  };
}


const days = (items: StreamItem[]) => items.map((item) => (item.kind === "typing" ? null : item.day ?? null));

const actions: FlowActions = {
  channelId: "c1",
  cardAction: vi.fn(async () => {}),
  control: vi.fn(async () => {}),
  openThread: vi.fn(),
  replyTo: vi.fn(),
};

function seedChannel(window: FlowRowEvent[]) {
  useFlowStore.getState().setChannel("c1", {
    ...emptyChannelState("c1"),
    channel: { id: "c1", projectId: "p1", kind: "direct", name: "阿澄", memberCap: 5, headSeq: 2, createdAt: "" },
    members: [member],
    people: { [member.agentId]: member },
    window,
  });
}

function renderStream(props: { onRetry: (id: string) => void; onDiscard: (id: string) => void }) {
  return render(
    <FlowActionsContext.Provider value={actions}>
      <ChatStream channelId="c1" loadOlder={vi.fn(async () => false)} {...props} />
    </FlowActionsContext.Provider>,
  );
}

beforeEach(() => {
  useFlowStore.getState().reset();
  useShellStore.setState((s) => ({ preferences: { ...s.preferences, locale: "zh" } }));
});

describe("buildStreamItems: 发送失败的行回到它写下的位置", () => {
  it("失败项按 createdAt 插回 10:00 与 11:00 两条事件之间，不再排最后", () => {
    const items = buildStreamItems(
      [userMessage(10, 1), userMessage(11, 2)],
      [outboxItem({ status: "failed", createdAt: ms(10, 30) })],
      [],
    );
    expect(items.map((item) => item.key)).toEqual(["e1", "ccm1", "e2"]);
  });

  it("还在发送和已落地的项仍排在全部事件之后，typing 占位仍在最后", () => {
    const items = buildStreamItems(
      [userMessage(10, 1), userMessage(11, 2)],
      [
        outboxItem({ clientMessageId: "cm-sending", status: "sending", createdAt: ms(10, 30) }),
        outboxItem({ clientMessageId: "cm-settled", status: "settled", createdAt: ms(10, 45), seq: 3 }),
      ],
      [{ agentId: "a1" }],
    );
    expect(items.map((item) => item.key)).toEqual(["e1", "e2", "ccm-sending", "ccm-settled", "ta1"]);
  });

  it("同一天的失败项不额外开日期，跨天时自己开一条", () => {
    const sameDay = buildStreamItems(
      [userMessage(10, 1), userMessage(11, 2)],
      [outboxItem({ status: "failed", createdAt: ms(10, 30) })],
      [],
    );
    expect(days(sameDay)).toEqual([at(10), null, null]);

    const nextDay = buildStreamItems(
      [userMessage(10, 1), userMessage(11, 2, 17)],
      [outboxItem({ status: "failed", createdAt: ms(10, 30, 17) })],
      [],
    );
    expect(days(nextDay)).toEqual([at(10), at(10, 30, 17), null]);

    
    const lateNight = buildStreamItems(
      [userMessage(10, 1), userMessage(11, 2, 17)],
      [outboxItem({ status: "failed", createdAt: ms(23, 0, 16) })],
      [],
    );
    expect(days(lateNight)).toEqual([at(10), null, at(11, 0, 17)]);
  });

  it("失败项夹在两条成员回复之间时，成员车道断开（不是同一段续行）", () => {
    const reply = (hour: number, seq: number): FlowRowEvent => ({
      seq,
      channelId: "c1",
      type: "message.posted",
      at: at(hour),
      actor: { kind: "agent", agentId: "a1" },
      payload: { messageId: `m${seq}`, text: "改好了" },
    } as FlowRowEvent);
    const items = buildStreamItems(
      [reply(10, 1), reply(11, 2)],
      [outboxItem({ status: "failed", createdAt: ms(10, 30) })],
      [],
    );
    expect(items.map((item) => (item.kind === "event" ? item.cont : null))).toEqual([false, null, false]);
  });
});

describe("失败回执：重试和丢弃", () => {
  it("两个控件都在，丢弃以这条消息的 clientMessageId 回调，重试仍然走 retry", () => {
    seedChannel([userMessage(10, 1), userMessage(11, 2)]);
    useFlowStore.getState().putOutbox(outboxItem({ status: "failed", createdAt: ms(10, 30) }));
    const onRetry = vi.fn();
    const onDiscard = vi.fn();
    renderStream({ onRetry, onDiscard });

    fireEvent.click(screen.getByText(t("zh", "flowSendFailedDiscard")));
    expect(onDiscard).toHaveBeenCalledWith("cm1");
    expect(onRetry).not.toHaveBeenCalled();

    fireEvent.click(screen.getByText(t("zh", "flowSendFailedRetry")));
    expect(onRetry).toHaveBeenCalledWith("cm1");
    expect(onDiscard).toHaveBeenCalledTimes(1);
  });

  it("丢弃文案 zh 与 en 各一份", () => {
    expect(t("zh", "flowSendFailedDiscard").trim()).not.toBe("");
    expect(t("en", "flowSendFailedDiscard").trim()).not.toBe("");
    expect(t("en", "flowSendFailedDiscard")).not.toBe(t("zh", "flowSendFailedDiscard"));
  });

  it("跨天的失败项在时间线里自己开一条日期分隔", () => {
    seedChannel([userMessage(10, 1), userMessage(11, 2, 17)]);
    useFlowStore.getState().putOutbox(outboxItem({ status: "failed", createdAt: ms(10, 30, 17) }));
    const { container } = renderStream({ onRetry: vi.fn(), onDiscard: vi.fn() });

    const rows = [...container.querySelectorAll("[data-row-key]")];
    expect(rows.map((row) => row.getAttribute("data-row-key"))).toEqual(["e1", "ccm1", "e2"]);
    expect(rows.map((row) => Boolean(row.querySelector(".flow-day")))).toEqual([true, true, false]);
  });
});
