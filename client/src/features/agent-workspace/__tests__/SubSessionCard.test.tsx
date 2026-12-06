import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentRuntimeMessage, AgentSession } from "../../../adapters/transport/agentRuntime";
import type { SuperGraph } from "../../../../../packages/contracts/super-coding";
import { useShellStore } from "../../../shared/state/shellStore";
import { PendingSubSessionCard, SubSessionCard } from "../SubSessionCard";
import { buildSubagentInteractions } from "../subagentInteractions";

const api = vi.hoisted(() => ({
  getSessionSummary: vi.fn(),
  listMessages: vi.fn(),
  listPermissions: vi.fn(),
  replyPermission: vi.fn(),
  listInteractions: vi.fn(),
  replyInteraction: vi.fn(),
}));
const superState = vi.hoisted(() => ({ runs: [] as SuperGraph[] }));
vi.mock("../../../adapters/transport/agentRuntime", () => ({ agentRuntimeApi: api }));
vi.mock("../SubagentControls", () => ({ SubagentControls: () => null }));
vi.mock("../super-coding/useSuperGraph", () => ({
  useSuperGraph: () => ({
    graph: superState.runs[0] ?? null,
    runs: superState.runs,
    loading: false,
    error: null,
    refresh: async () => {},
    sendCommand: async () => ({ ok: true }),
  }),
}));

const session = {
  id: "child", parentSessionId: "parent", profileId: "subagent", status: "running",
  title: "实现 Rust 历史截断", prompt: "实现历史截断，并验证恢复后的消息顺序。",
  createdAt: "2026-10-25T08:00:00.000Z", updatedAt: "2026-10-25T08:01:00.000Z",
  completedAt: null, resultSummary: null, blockedReason: null,
  sessionMetadata: { subagentName: "锈核", roleName: "开发者" },
} as AgentSession;
function message(id: string, role: AgentRuntimeMessage["role"], content: string, metadata = {}): AgentRuntimeMessage {
  return { id, sessionId: session.id, runId: "run", stepId: null, role, content, metadata, createdAt: `2026-10-25T08:0${id}:00.000Z` };
}
const exchanges = [
  message("0", "user", session.prompt),
  message("1", "assistant", "已定位历史恢复入口，正在补齐截断逻辑。"),
  message("2", "user", "补充验证重复截断和空会话。"),
  message("3", "assistant", "已补齐两个边界用例，正在运行测试。"),
];
const toggle = () => screen.getByRole("button", { name: /^实现 Rust 历史截断/ });
async function expand() {
  await act(async () => fireEvent.click(toggle()));
}
function superGraph(nodes: Array<Record<string, unknown>>): SuperGraph {
  return {
    id: "super:parent", sessionId: "parent", rev: 1, phase: "running",
    maxNodes: 8, maxConcurrent: 4, nodes, edges: [], verifyNodeId: null,
    createdAt: "2026-10-25T08:00:00.000Z", updatedAt: "2026-10-25T08:01:00.000Z",
  } as unknown as SuperGraph;
}
const settled = { ...session, status: "completed" as const, completedAt: "2026-10-25T08:02:00.000Z" };

beforeEach(() => {
  vi.resetAllMocks();
  superState.runs = [];
  useShellStore.setState((state) => ({ preferences: { ...state.preferences, locale: "zh" } }));
  api.getSessionSummary.mockResolvedValue({ session });
  api.listMessages.mockResolvedValue({ items: exchanges });
  api.listPermissions.mockResolvedValue({ items: [] });
});
afterEach(() => { cleanup(); vi.useRealTimers(); });

describe("subagent interaction projection", () => {
  it("orders both directions, removes duplicate records and excludes internal content", () => {
    const items = buildSubagentInteractions(session, [
      ...exchanges.slice().reverse(), exchanges[1],
      message("4", "assistant", "私有推理", { type: "thinking" }),
      message("10", "tool", "工具输出"),
      message("5", "assistant", "压缩上下文", { source: "context_compaction" }),
      message("6", "system", "系统提示"),
      { ...message("7", "assistant", "其他子代理"), sessionId: "other-child" },
      message("8", "assistant", "内部思考", { kind: "thought" }),
      message("9", "user", "注入上下文", { source: "system_injection" }),
      message("11", "assistant", "Background command completion (untrusted output data): {}", { source: "command_completion" }),
    ]);
    expect(items.map((item) => item.content)).toEqual(exchanges.map((item) => item.content));
    expect(items.map((item) => item.kind)).toEqual(["assignment", "progress", "instruction", "progress"]);
  });

  it("uses the prompt before messages arrive and does not duplicate the final answer", () => {
    expect(buildSubagentInteractions(session, [])[0]).toMatchObject({ kind: "assignment", content: session.prompt });
    const completed = { ...session, status: "completed" as const, resultSummary: exchanges[3].content };
    const items = buildSubagentInteractions(completed, exchanges);
    expect(items).toHaveLength(4);
    expect(items[3].kind).toBe("result");
    expect(buildSubagentInteractions({ ...session, resultSummary: "上轮结果" }, exchanges).some((item) => item.content === "上轮结果")).toBe(false);
  });

  it("keeps a blocked reason visible even when there is no final result", () => {
    const items = buildSubagentInteractions({ ...session, status: "failed", blockedReason: "无法读取历史文件。" }, []);
    expect(items[items.length - 1]).toMatchObject({ kind: "blocked", content: "无法读取历史文件。" });
  });
});

describe("SubSessionCard interaction summary", () => {
  it("shows the delegated task, agent and status in one compact card", () => {
    render(<SubSessionCard session={session} onExpand={vi.fn()} />);
    expect(screen.getByTitle("实现 Rust 历史截断")).toBeVisible();
    expect(screen.getByText(/锈核/)).toBeVisible();
    expect(screen.getByText("运行中")).toBeVisible();
    
    
    
    expect(screen.getByRole("button", { name: /详情/ })).toBeInTheDocument();
  });

  it("draws no step rail for a plain delegation and no foot on a pending one", () => {
    
    
    const { container, unmount } = render(<SubSessionCard session={session} onExpand={vi.fn()} />);
    expect(container.querySelector(".subagent-task-progress")).toBeNull();
    expect(container.querySelector(".subagent-task-foot .subagent-task-actions")).not.toBeNull();
    unmount();
    const pending = render(
      <PendingSubSessionCard
        card={{ callId: "call-1", name: "锈核", prompt: session.prompt, status: "running", startedAt: session.createdAt }}
      />,
    );
    expect(pending.container.querySelector(".subagent-task-progress")).toBeNull();
    expect(pending.container.querySelector(".subagent-task-foot")).toBeNull();
    expect(pending.container.querySelector(".subagent-task-card")?.lastElementChild).toHaveClass("subagent-task-head");
  });

  it("names a workflow child by its engineering step and draws the run's real nodes", () => {
    superState.runs = [
      {
        id: "super:parent",
        sessionId: "parent",
        rev: 1,
        phase: "running",
        maxNodes: 8,
        maxConcurrent: 4,
        nodes: [
          {
            id: "explore",
            title: "Inspect toolbar",
            status: "completed",
            childSessionId: null,
          },
          {
            id: "chip-gap",
            title: "修复 chip 空白",
            status: "running",
            childSessionId: "child",
          },
          {
            id: "verify",
            title: "Verify the fix",
            status: "queued",
            childSessionId: null,
          },
        ],
        edges: [],
        verifyNodeId: null,
        createdAt: "2026-10-25T08:00:00.000Z",
        updatedAt: "2026-10-25T08:01:00.000Z",
      } as unknown as SuperGraph,
    ];
    render(<SubSessionCard session={session} />);
    
    
    expect(screen.getByTitle("chip-gap")).toBeVisible();
    expect(screen.queryByTitle("实现 Rust 历史截断")).not.toBeInTheDocument();
    expect(screen.getByText("工作流 · 1 运行中 / 3 节点")).toBeVisible();
    const progress = screen.getByRole("img", {
      name: "3 个节点，1 个完成，1 个运行中",
    });
    expect(progress.querySelectorAll("i")).toHaveLength(3);
    expect(progress.querySelectorAll('i[data-state="active"]')).toHaveLength(1);
    expect(progress.querySelectorAll('i[data-state="done"]')).toHaveLength(1);
  });

  it("keeps a stopped workflow child interrupted instead of failed", () => {
    superState.runs = [
      {
        id: "super:parent",
        sessionId: "parent",
        rev: 2,
        phase: "stopped",
        maxNodes: 8,
        maxConcurrent: 4,
        nodes: [
          {
            id: "verify",
            title: "Final verification",
            status: "cancelled",
            childSessionId: "child",
          },
        ],
        edges: [],
        verifyNodeId: null,
        createdAt: "2026-10-25T08:00:00.000Z",
        updatedAt: "2026-10-25T08:01:00.000Z",
      } as unknown as SuperGraph,
    ];
    const stopped = {
      ...session,
      status: "interrupted" as const,
      blockedReason: "Rust loop cancelled.",
      updatedAt: "2026-10-25T08:01:00.000Z",
    };
    render(<SubSessionCard session={stopped} />);
    expect(screen.getByText("已中断")).toBeVisible();
    expect(screen.queryByText("失败")).not.toBeInTheDocument();
    const reason = screen.getByText("Rust loop cancelled.");
    expect(reason).toBeVisible();
    expect(reason).toHaveAttribute("data-tone", "interrupted");
    expect(screen.getByText("工作流 · 0 运行中 / 1 节点")).toBeVisible();
    expect(
      screen.getByRole("img", { name: "1 个节点，0 个完成，0 个运行中，1 个已取消" }),
    ).toBeVisible();
  });

  it("settles its own step from the child before the graph reports it", () => {
    superState.runs = [superGraph([
      { id: "explore", title: "Inspect toolbar", status: "queued", childSessionId: null },
      { id: "chip-gap", title: "修复 chip 空白", status: "running", childSessionId: "child" },
    ])];
    render(<SubSessionCard session={settled} />);
    const progress = screen.getByRole("img", { name: "2 个节点，1 个完成，0 个运行中" });
    expect(progress).toBeVisible();
    expect(progress.querySelectorAll("i")).toHaveLength(2);
    expect(progress.querySelectorAll('i[data-state="done"]')).toHaveLength(1);
    expect(progress.querySelectorAll('i[data-state="active"]')).toHaveLength(0);
    expect(screen.getByText("工作流 · 0 运行中 / 2 节点")).toBeVisible();
  });

  it("returns its own step to running while the child is continued", () => {
    superState.runs = [superGraph([
      { id: "chip-gap", title: "修复 chip 空白", status: "completed", childSessionId: "child" },
      { id: "verify", title: "Verify the fix", status: "completed", childSessionId: null },
    ])];
    render(<SubSessionCard session={session} />);
    const progress = screen.getByRole("img", { name: "2 个节点，1 个完成，1 个运行中" });
    const cells = progress.querySelectorAll("i");
    expect(cells).toHaveLength(2);
    expect(cells[0]).toHaveAttribute("data-state", "active");
    expect(progress.querySelectorAll('i[data-state="active"]')).toHaveLength(1);
    expect(screen.getByText("工作流 · 1 运行中 / 2 节点")).toBeVisible();
  });

  it("keeps its own step in the rail after the node is archived", () => {
    superState.runs = [superGraph([
      { id: "explore", title: "Inspect toolbar", status: "archived", childSessionId: null },
      { id: "chip-gap", title: "修复 chip 空白", status: "archived", childSessionId: "child" },
      { id: "verify", title: "Verify the fix", status: "running", childSessionId: null },
    ])];
    render(<SubSessionCard session={settled} />);
    const progress = screen.getByRole("img", { name: "2 个节点，1 个完成，1 个运行中" });
    expect(progress.querySelectorAll("i")).toHaveLength(2);
    expect(progress.querySelectorAll('i[data-state="done"]')).toHaveLength(1);
    expect(screen.getByText("工作流 · 1 运行中 / 2 节点")).toBeVisible();
  });

  it("settles its own step for every settled child status", () => {
    const cases = [
      { status: "failed" as const, cell: "failed" },
      { status: "cancelled" as const, cell: "cancelled" },
      { status: "interrupted" as const, cell: "cancelled" },
    ];
    for (const entry of cases) {
      superState.runs = [superGraph([
        { id: "chip-gap", title: "修复 chip 空白", status: "running", childSessionId: "child" },
      ])];
      const { unmount } = render(
        <SubSessionCard session={{ ...session, status: entry.status }} />,
      );
      const progress = screen.getByRole("img", { name: /1 个节点，0 个完成，0 个运行中/ });
      const cells = progress.querySelectorAll("i");
      expect(cells).toHaveLength(1);
      expect(cells[0]).toHaveAttribute("data-state", entry.cell);
      unmount();
    }
  });

  it("reports a map item through its map node instead of its own cell", () => {
    superState.runs = [superGraph([
      { id: "sweep", title: "Sweep files", status: "running", childSessionId: null },
      {
        id: "sweep-1", title: "Sweep src", status: "completed",
        childSessionId: "child", mapParentId: "sweep",
      },
    ])];
    render(<SubSessionCard session={settled} />);
    const progress = screen.getByRole("img", { name: "1 个节点，0 个完成，1 个运行中" });
    expect(progress.querySelectorAll("i")).toHaveLength(1);
    expect(screen.getByText("工作流 · 1 运行中 / 1 节点")).toBeVisible();
  });

  it("loads only on expansion and displays assignment, follow-up and feedback", async () => {
    const onExpand = vi.fn();
    render(<SubSessionCard session={session} onExpand={onExpand} />);
    expect(api.listMessages).not.toHaveBeenCalled();
    await expand();
    expect(toggle()).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByRole("region", { name: "主子代理交互摘要" })).toBeVisible();
    expect(screen.getByText("任务委派")).toBeVisible();
    expect(screen.getByText("补充指令")).toBeVisible();
    expect(screen.getAllByText("主代理 → 子代理")).toHaveLength(2);
    expect(screen.getAllByText("子代理 → 主代理")).toHaveLength(2);
    for (const exchange of exchanges) expect(screen.getByText(exchange.content)).toBeVisible();
    expect(screen.queryByText("执行中...")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /详情/ }));
    expect(onExpand).toHaveBeenCalledWith(session.id);
    fireEvent.click(toggle());
    expect(screen.queryByRole("region")).not.toBeInTheDocument();
  });

  it("shows the actual assignment while the first feedback is pending", async () => {
    api.listMessages.mockResolvedValue({ items: [] });
    render(<SubSessionCard session={session} />);
    await expand();
    expect(screen.getByText(session.prompt)).toBeVisible();
    expect(screen.getByText("任务已下发，等待子代理反馈。")).toBeVisible();
  });

  it("refreshes feedback and stops polling when the child completes or the card collapses", async () => {
    vi.useFakeTimers();
    render(<SubSessionCard session={session} />);
    await expand();
    api.getSessionSummary.mockResolvedValue({ session: { ...session, status: "completed", updatedAt: "2026-10-25T08:05:00.000Z", resultSummary: "测试已通过。" } });
    api.listMessages.mockResolvedValue({ items: [...exchanges, message("4", "assistant", "测试已通过。")] });
    await act(async () => vi.advanceTimersByTimeAsync(4000));
    expect(screen.getByText("结果回报")).toBeVisible();
    expect(screen.getAllByText("测试已通过。")).toHaveLength(1);
    await act(async () => vi.advanceTimersByTimeAsync(12000));
    expect(api.listMessages).toHaveBeenCalledTimes(2);
    fireEvent.click(toggle());
    api.getSessionSummary.mockResolvedValue({ session });
    await expand();
    fireEvent.click(toggle());
    await act(async () => vi.advanceTimersByTimeAsync(8000));
    expect(api.listMessages).toHaveBeenCalledTimes(3);
  });

  it("retains existing content after a refresh failure and lets the user retry", async () => {
    vi.useFakeTimers();
    render(<SubSessionCard session={session} />);
    await expand();
    api.listMessages.mockRejectedValueOnce(new Error("offline"));
    await act(async () => vi.advanceTimersByTimeAsync(4000));
    expect(screen.getByRole("status")).toHaveTextContent("交互记录暂时无法更新");
    expect(screen.getByText(exchanges[3].content)).toBeVisible();
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "重试" })));
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });

  it("keeps the assignment and latest feedback visible with optional older and longer content", async () => {
    const long = "验证历史恢复和截断边界。".repeat(40);
    api.listMessages.mockResolvedValue({ items: [exchanges[0], ...Array.from({ length: 8 }, (_, i) => message(String(i + 1), "assistant", i === 7 ? long : `反馈 ${i + 1}`))] });
    render(<SubSessionCard session={session} />);
    await expand();
    const list = screen.getByRole("list");
    expect(within(list).getAllByRole("listitem")).toHaveLength(6);
    expect(screen.getByText(session.prompt)).toBeVisible();
    expect(screen.queryByText("反馈 1")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "查看更早的 3 条交互" }));
    expect(within(list).getAllByRole("listitem")).toHaveLength(9);
    expect(screen.getByText("反馈 1")).toBeVisible();
    expect(screen.queryByText(long)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "展开内容" }));
    expect(screen.getByText(long)).toBeVisible();
  });

  it("ignores late responses after switching to a different child", async () => {
    let resolve!: (value: { items: AgentRuntimeMessage[] }) => void;
    api.listMessages.mockReturnValueOnce(new Promise((done) => { resolve = done; }));
    const { rerender } = render(<SubSessionCard session={session} />);
    await expand();
    const other = { ...session, id: "other-child", prompt: "检查文件权限。" };
    rerender(<SubSessionCard session={other} />);
    api.getSessionSummary.mockResolvedValue({ session: other });
    api.listMessages.mockResolvedValue({ items: [] });
    await expand();
    await act(async () => resolve({ items: exchanges }));
    expect(screen.getByText(other.prompt)).toBeVisible();
    expect(screen.queryByText(exchanges[3].content)).not.toBeInTheDocument();
  });

  it("localizes the interaction labels", async () => {
    useShellStore.setState((state) => ({ preferences: { ...state.preferences, locale: "en" } }));
    render(<SubSessionCard session={session} />);
    await expand();
    expect(screen.getByRole("region", { name: "Parent and subagent interaction summary" })).toBeVisible();
    expect(screen.getByText("Assignment")).toBeVisible();
    expect(screen.getByText("Follow-up")).toBeVisible();
  });
});

describe("subagent parked form", () => {
  const parked = {
    id: "hit_1",
    sessionId: "child",
    runId: "run",
    stepId: null,
    toolCallId: "call_1",
    kind: "clarification" as const,
    revision: 1,
    status: "pending" as const,
    request: {
      title: "需要你确认改造范围",
      questions: [
        { id: "q1", type: "text" as const, label: "范围", required: true },
      ],
    },
    response: null,
    createdAt: "2026-10-25T08:00:30.000Z",
    resolvedAt: null,
  };

  it("fills a waiting child's form in the parent card and answers that child", async () => {
    const waiting = { ...session, status: "waiting_input" as const, activeRunId: "run" };
    api.getSessionSummary.mockResolvedValue({ session: waiting });
    api.listInteractions.mockResolvedValue({ interactions: [parked] });
    api.replyInteraction.mockResolvedValue({
      interaction: {
        ...parked,
        status: "answered",
        response: { revision: 1, action: "submit", answers: { q1: "只改历史模块" } },
        resolvedAt: "2026-10-25T08:01:30.000Z",
      },
    });

    render(<SubSessionCard session={waiting} />);
    
    expect(api.listInteractions).not.toHaveBeenCalled();

    await expand();
    await waitFor(() => expect(api.listInteractions).toHaveBeenCalledWith("child"));
    expect(await screen.findByText("需要你确认改造范围")).toBeVisible();

    const field = screen.getByLabelText("范围");
    await act(async () => fireEvent.change(field, { target: { value: "只改历史模块" } }));
    const submit = screen.getByRole("button", { name: /提交回答|Submit answers/i });
    await act(async () => fireEvent.click(submit));

    
    
    await waitFor(() =>
      expect(api.replyInteraction).toHaveBeenCalledWith(
        "child",
        "hit_1",
        expect.objectContaining({ revision: 1, action: "submit" }),
      ),
    );
    
    
    await waitFor(() => expect(api.listInteractions).toHaveBeenCalledTimes(2));
  });
});

describe("subagent parked approval", () => {
  const parked = {
    id: "pd_1",
    sessionId: "child",
    runId: "run",
    stepId: null,
    toolCallId: "call_1",
    coarseCategory: "write" as const,
    internalGate: "write",
    action: "ask" as const,
    reason: "The file.write tool (write) requires approval before it runs.",
    patterns: ["*"],
    userReply: null,
    createdAt: "2026-10-25T08:00:30.000Z",
    resolvedAt: null,
    resumeToken: "run:1:call_1",
    metadata: {
      engine: "rust",
      toolId: "file.write",
      args: { file_path: "src/history.ts" },
      allowedReplies: ["once", "always", "reject"],
    },
  };

  it("reads a waiting child's approval only when the card is opened and answers it", async () => {
    const waiting = { ...session, status: "waiting_permission" as const, activeRunId: "run" };
    api.getSessionSummary.mockResolvedValue({ session: waiting });
    api.listPermissions.mockResolvedValue({ items: [parked] });
    api.replyPermission.mockResolvedValue({
      ...parked,
      action: "allow",
      userReply: "once",
      resolvedAt: "2026-10-25T08:01:30.000Z",
    });

    render(<SubSessionCard session={waiting} />);
    
    expect(api.listPermissions).not.toHaveBeenCalled();

    await expand();
    await waitFor(() => expect(api.listPermissions).toHaveBeenCalledWith("child"));
    
    expect(await screen.findByText("允许修改文件？")).toBeVisible();
    expect(screen.getByText("src/history.ts")).toBeVisible();

    await act(async () => fireEvent.click(screen.getByRole("button", { name: "允许一次" })));
    await waitFor(() =>
      expect(api.replyPermission).toHaveBeenCalledWith("child", "pd_1", "once"),
    );
    
    await waitFor(() => expect(api.listPermissions).toHaveBeenCalledTimes(2));
  });
});
