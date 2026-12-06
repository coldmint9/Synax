





import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useShellStore } from "../../../../shared/state/shellStore";
import { emptyChannelState } from "../../data/flow-reducers";
import { useFlowStore } from "../../data/flow-store";
import type { FlowMember, FlowMemberWork } from "../../data/flow-types";
import { WorkingStrip } from "../ChatStream";
import { FlowActionsContext, type FlowActions } from "../flow-actions";

const members: FlowMember[] = [
  { agentId: "a1", name: "前端", role: "前端", hue: 262, joinedSeq: 0 },
  { agentId: "a2", name: "调研", role: "调研", hue: 168, joinedSeq: 1 },
];

const working: FlowMemberWork = {
  agentId: "a1",
  sessionId: "ars_flow_member_hash_1",
  status: "working",
  activity: "npx vitest run src/features/agent-workspace",
  since: "2026-11-16T09:59:00.000Z",
  counts: { all: 9, writes: 4, risky: 0, failed: 0 },
  points: [
    { id: "c1", at: "2026-11-16T09:59:10.000Z", kind: "read", text: "rg sessionLastVisit", state: "done" },
    { id: "c2", at: "2026-11-16T09:59:30.000Z", kind: "exec", text: "npx vitest run src/features/agent-workspace", state: "running" },
  ],
};





const waiting: FlowMemberWork = { ...working, status: "waiting" };

const actions: FlowActions = {
  channelId: "c1",
  cardAction: vi.fn(async () => {}),
  control: vi.fn(async () => {}),
  openThread: vi.fn(),
  replyTo: vi.fn(),
};

function seed(work: Record<string, FlowMemberWork>) {
  useFlowStore.getState().setChannel("c1", {
    ...emptyChannelState("c1"),
    channel: { id: "c1", projectId: "p1", kind: "direct", name: "阿澈", memberCap: 5, headSeq: 1, createdAt: "" },
    members,
    people: Object.fromEntries(members.map((m) => [m.agentId, m])),
    receipts: { "m1": [{ label: "前端 接手", action: "new_thread", agentId: "a1" }] },
    memberWork: work,
  });
}

const renderStrip = () =>
  render(
    <FlowActionsContext.Provider value={actions}>
      <WorkingStrip messageId="m1" />
    </FlowActionsContext.Provider>,
  );

beforeEach(() => {
  useFlowStore.getState().reset();
  useShellStore.setState((s) => ({ preferences: { ...s.preferences, locale: "zh" } }));
});

describe("WorkingStrip", () => {
  it("在「接手」回执下面显示成员停下来问的那一句", () => {
    seed({ a1: waiting });
    renderStrip();
    expect(screen.getByText("前端")).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveAttribute("data-status", "waiting");
    expect(screen.getByTestId("q-avatar")).toHaveAttribute("data-state", "waiting");
    expect(screen.getByTestId("q-avatar")).toHaveAttribute("data-motion", "static");
    
    expect(screen.getByRole("status").querySelector(".flow-av")).not.toHaveAttribute("data-busy");
    expect(screen.getByRole("status")).toHaveTextContent("等你处理 · npx vitest run src/features/agent-workspace");
  });

  it("正在跑的成员让位给流末尾的思考气泡，不在这里重复一遍", () => {
    seed({ a1: working });
    renderStrip();
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("动作明细默认收起，点开才列出来", () => {
    seed({ a1: waiting });
    renderStrip();
    expect(screen.queryByText("rg sessionLastVisit")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /动作 9/ }));
    expect(screen.getByText("rg sessionLastVisit")).toBeInTheDocument();
    
    expect(screen.getAllByTitle("npx vitest run src/features/agent-workspace")).toHaveLength(2);
  });

  it("成员空闲后这一行就消失", () => {
    seed({ a1: waiting });
    renderStrip();
    expect(screen.getByText("前端")).toBeInTheDocument();
    act(() => seed({}));
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("没有接手回执的消息不显示任何工作行", () => {
    seed({ a1: waiting });
    render(
      <FlowActionsContext.Provider value={actions}>
        <WorkingStrip messageId="m2" />
      </FlowActionsContext.Provider>,
    );
    expect(screen.queryByRole("status")).toBeNull();
  });
});
