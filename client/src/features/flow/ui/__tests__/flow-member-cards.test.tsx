import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useShellStore } from "../../../../shared/state/shellStore";
import { useFlowStore } from "../../data/flow-store";
import type { FlowCard } from "../../data/flow-types";
import { FlowCardView } from "../cards/registry";
import { PeerLine, PostDetail } from "../cards/MemberCards";
import { FlowActionsContext, type FlowActions } from "../flow-actions";

function actions(over: Partial<FlowActions> = {}): FlowActions {
  return {
    channelId: "c1",
    cardAction: vi.fn(async () => {}),
    control: vi.fn(async () => {}),
    openThread: vi.fn(),
    replyTo: vi.fn(),
    ...over,
  };
}

function withActions(value: FlowActions, children: ReactNode) {
  return <FlowActionsContext.Provider value={value}>{children}</FlowActionsContext.Provider>;
}

beforeEach(() => {
  useFlowStore.getState().reset();
  useShellStore.setState((s) => ({ preferences: { ...s.preferences, locale: "zh" } }));
});

describe("member-agent cards (design 2026-11-13)", () => {
  it("a result card with a structured result leads with it and folds the session text", () => {
    const card: FlowCard = {
      cardId: "r1",
      kind: "result",
      threadId: "t1",
      revision: 1,
      state: "open",
      data: {
        title: "修登录",
        summary: "",
        body: "会话里说的一大段话",
        files: [],
        result: {
          threadId: "t1",
          runId: "run1",
          sessionId: "s1",
          outcome: "partial",
          conclusion: "登录修好了，回归还差一项",
          changes: [],
          checks: [{ id: "c1", command: "pnpm test auth", status: "passed" }],
          risks: ["旧 token 会被踢下线"],
          questions: [],
          missingChecks: ["e2e"],
          unpassedChecks: ["smoke"],
          at: "2026-11-13T00:00:00.000Z",
        },
        sessionChain: [
          { sessionId: "s0aaaaaaaaaa", reason: "开始", state: "superseded", at: "2026-11-13T00:00:00.000Z" },
          { sessionId: "s1bbbbbbbbbb", reason: "上下文满了", state: "active", at: "2026-11-13T00:00:00.000Z" },
        ],
      },
    };
    render(withActions(actions(), <FlowCardView card={card} />));
    expect(screen.getByText("登录修好了，回归还差一项")).toBeTruthy();
    expect(screen.getByText("待验")).toBeTruthy();
    expect(screen.getByText("pnpm test auth")).toBeTruthy();
    expect(screen.getByText("验收项未上报的检查：e2e")).toBeTruthy();
    expect(screen.getByText("未通过的必需检查：smoke")).toBeTruthy();
    expect(screen.getByText("旧 token 会被踢下线")).toBeTruthy();
    
    const folded = screen.getByText("会话原文").closest("details");
    expect(folded).not.toBeNull();
    expect(folded!.open).toBe(false);
    expect(screen.getByRole("list", { name: "会话链" }).children).toHaveLength(2);
  });

  it("a result card without a structured result keeps today's layout", () => {
    const card: FlowCard = {
      cardId: "r2",
      kind: "result",
      threadId: "t1",
      revision: 1,
      state: "open",
      data: { title: "旧结果", summary: "做完了", files: [] },
    };
    render(withActions(actions(), <FlowCardView card={card} />));
    expect(screen.getByText("做完了")).toBeTruthy();
    expect(screen.getByText("已完成")).toBeTruthy();
    expect(screen.queryByText("会话原文")).toBeNull();
  });

  it("a handoff card names both members, the reason and the state, and opens the thread", async () => {
    const value = actions();
    const card: FlowCard = {
      cardId: "h1",
      kind: "handoff",
      threadId: "t1",
      revision: 1,
      state: "open",
      data: {
        title: "修登录",
        from: "yan",
        to: "you",
        reason: "改完了，交给测试验证",
        summary: "结论：已修复；改动 2 处；检查 1 项",
        state: "offered",
        auto: true,
        handoffId: "ho1",
      },
    };
    render(withActions(value, <FlowCardView card={card} />));
    expect(screen.getByText("yan 把事项交给 you")).toBeTruthy();
    expect(screen.getByText("改完了，交给测试验证")).toBeTruthy();
    expect(screen.getByText("等待接手")).toBeTruthy();
    expect(screen.getByText("自动交接")).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "查看会话" }));
    expect(value.openThread).toHaveBeenCalledWith("t1");
  });

  it("a post's long form is shown in full under its title", () => {
    const { container } = render(<PostDetail detail={{ title: "交接清单", body: "1. **修前基线**\n2. 语言口径" }} />);
    
    expect(container.querySelector("details")).toBeNull();
    expect(container.querySelector("summary")).toBeNull();
    expect(container.querySelector(".flow-post-detail-title")!.textContent).toBe("交接清单");
    expect(container.querySelector(".flow-md strong")!.textContent).toBe("修前基线");
    expect(container.textContent).toContain("语言口径");
    expect(container.querySelector(".flow-post-detail-peek")).toBeNull();
  });

  it("a post without detail adds nothing", () => {
    const { container } = render(<PostDetail />);
    expect(container.innerHTML).toBe("");
  });

  it("a post whose body is only whitespace adds nothing", () => {
    const { container } = render(<PostDetail detail={{ title: "交接清单", body: "  \n\t " }} />);
    expect(container.innerHTML).toBe("");
  });

  it("member-to-member traffic is a one-line A → B card that opens to the full text", async () => {
    const { container } = render(
      withActions(actions(), <PeerLine from="yan" peer={{ kind: "request", to: "you" }} text="回归要跑哪几个？" />),
    );
    const details = container.querySelector("details.flow-peer") as HTMLDetailsElement;
    expect(details.open).toBe(false);
    expect(screen.getByText("请教")).toBeTruthy();
    expect(container.querySelector(".flow-peer .txt")!.textContent).toBe("回归要跑哪几个？");
    expect(container.querySelectorAll(".flow-peer .flow-av")).toHaveLength(2);
    await userEvent.click(screen.getByText("请教"));
    expect(details.open).toBe(true);
    expect(container.querySelector(".flow-peer-full")!.textContent).toBe("回归要跑哪几个？");
  });
});
