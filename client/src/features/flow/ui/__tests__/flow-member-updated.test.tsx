






import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useShellStore } from "../../../../shared/state/shellStore";
import { applySnapshot } from "../../data/flow-reducers";
import { useFlowStore } from "../../data/flow-store";
import type { FlowEvent, FlowMember } from "../../data/flow-types";
import { AT, snapshot } from "../../data/__tests__/flow-fixtures";
import { ChatStream } from "../ChatStream";
import { FlowActionsContext, type FlowActions } from "../flow-actions";

vi.mock("virtua", () => ({
  Virtualizer: ({ data, children }: { data: unknown[]; children: (item: unknown) => React.ReactNode }) => data.map(children),
}));

const che: FlowMember = { agentId: "che", name: "阿澄", role: "前端", hue: 262, joinedSeq: 1 };
const edited: FlowMember = { ...che, role: "后端", hue: 20 };
const legacy: FlowMember = { agentId: "bei", name: "老砚", role: "后端", hue: 20, joinedSeq: 0 };

function updatedEvent(seq: number, member: FlowMember): FlowEvent {
  return { seq, channelId: "c1", type: "member.updated", at: AT, actor: { kind: "system" }, payload: { member } };
}

function joinedEvent(seq: number, member: FlowMember): FlowEvent {
  return { seq, channelId: "c1", type: "member.joined", at: AT, actor: { kind: "system" }, payload: { member } };
}

const actions: FlowActions = {
  channelId: "c1",
  cardAction: vi.fn(async () => {}),
  control: vi.fn(async () => {}),
  openThread: vi.fn(),
  replyTo: vi.fn(),
};


function seed(events: FlowEvent[]) {
  useFlowStore.getState().setChannel("c1", applySnapshot(snapshot(events, { members: [che, legacy] })));
}

function renderStream() {
  return render(
    <FlowActionsContext.Provider value={actions}>
      <ChatStream channelId="c1" loadOlder={vi.fn(async () => false)} onRetry={vi.fn()} onDiscard={vi.fn()} />
    </FlowActionsContext.Provider>,
  );
}

beforeEach(() => {
  useFlowStore.getState().reset();
  useShellStore.setState((s) => ({ preferences: { ...s.preferences, locale: "zh" } }));
});

describe("ChatStream: 成员资料更新", () => {
  it("member.updated 不渲染，也不在窗口里占一行", () => {
    seed([updatedEvent(2, edited)]);
    const { container } = renderStream();

    expect(screen.queryByText(/更新了资料/)).toBeNull();
    expect(container.querySelectorAll(".flow-sys")).toHaveLength(0);
    const state = useFlowStore.getState().channels.c1!;
    expect(state.window).toHaveLength(0);
    
    expect(state.members).toEqual([edited, legacy]);
    expect(state.people.che).toEqual(edited);
  });

  it("旧账本里的 member.joined 仍读作「加入，负责{role}」", () => {
    seed([joinedEvent(1, legacy)]);
    renderStream();
    expect(screen.getByText("老砚 加入，负责后端")).toBeInTheDocument();
    expect(screen.queryByText(/更新了资料/)).toBeNull();
  });

  it("同一段流里只有加入成行，资料更新不成行", () => {
    seed([joinedEvent(1, legacy), updatedEvent(2, edited)]);
    const { container } = renderStream();

    expect(screen.getByText("老砚 加入，负责后端")).toBeInTheDocument();
    expect(screen.queryByText(/更新了资料/)).toBeNull();
    expect(screen.queryByText("阿澄 加入，负责前端")).toBeNull();
    expect(container.querySelectorAll(".flow-sys")).toHaveLength(1);
  });
});
