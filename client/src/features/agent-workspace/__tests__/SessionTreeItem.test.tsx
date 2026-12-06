import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, screen, render as testingRender } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { ContextMenuProvider } from "../../../shared/ui/context-menu/ContextMenuProvider";

const render: typeof testingRender = (ui, options) => testingRender(ui, {
  wrapper: ({ children }) => <MemoryRouter><ContextMenuProvider>{children}</ContextMenuProvider></MemoryRouter>,
  ...options,
});
import type {
  AgentRuntimeMessage,
  AgentSession,
  AutoResumeItem,
} from "../../../adapters/transport/agentRuntime";
import type { SuperGraph } from "../../../../../packages/contracts/super-coding";
import { useAgentSessionStore } from "../state/agentSessionStore";
import { useAutoResumeStore } from "../state/autoResumeStore";
import { SessionTreeItem } from "../SessionTreeItem";
import type { SessionTreeNode } from "../useSessionList";
import { useShellStore } from "../../../shared/state/shellStore";
import { useApiConnectivityStore } from "../../../shared/lib/apiConnectivity";


const backgroundTasks = vi.hoisted(() => ({
  live: new Set<string>(),
  superRuns: new Set<string>(),
}));
vi.mock("../state/sessionBackgroundTaskIndex", () => ({
  useLiveBackgroundTasks: (sessionId: string) => backgroundTasks.live.has(sessionId),
  sessionHasLiveBackgroundTasks: (sessionId: string) =>
    backgroundTasks.live.has(sessionId),
  useLiveSuperRun: (sessionId: string) => backgroundTasks.superRuns.has(sessionId),
  sessionHasLiveSuperRun: (sessionId: string) =>
    backgroundTasks.superRuns.has(sessionId),
}));

function makeSession(overrides: Partial<AgentSession> = {}): AgentSession {
  return {
    id: "sess-1",
    projectId: "p1",
    parentSessionId: null,
    childSessionIds: [],
    nodeId: null,
    profileId: "synax",
    status: "running",
    title: "Run a command",
    prompt: "hello",
    contextSnapshotId: null,
    thinkingMode: "standard",
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-02T00:00:00Z",
    completedAt: null,
    resultSummary: null,
    blockedReason: null,
    skillIds: [],
    activeRunId: "run-1",
    pendingResumeToken: null,
    model: null,
    ...overrides,
  };
}

function makeNode(session: AgentSession, depth = 0): SessionTreeNode {
  return { session, depth, children: [], expanded: true };
}


function superRun(): SuperGraph {
  return {
    id: "super:sess-1",
    sessionId: "sess-1",
    rev: 1,
    phase: "running",
    maxNodes: 8,
    maxConcurrent: 4,
    nodes: [],
    edges: [],
    verifyNodeId: null,
    createdAt: "2026-01-02T00:00:00Z",
    updatedAt: "2026-01-02T00:00:00Z",
  };
}


function backgroundMetadata(extra: Record<string, unknown> = {}) {
  return {
    superWorkspace: {
      sessionId: "sess-1",
      rev: 1,
      runs: [superRun()],
      updatedAt: "2026-01-02T00:00:00Z",
    },
    ...extra,
  };
}


function autoResumeEntry(overrides: Partial<AutoResumeItem> = {}): AutoResumeItem {
  return {
    sessionId: "sess-1",
    projectId: "p1",
    title: "Run a command",
    cause: "restart",
    phase: "queued",
    attempts: 0,
    enqueuedAt: "2026-01-02T00:00:00Z",
    updatedAt: "2026-01-02T00:00:00Z",
    nextAttemptAt: null,
    lastError: null,
    ...overrides,
  };
}

const noop = () => {};

describe("SessionTreeItem", () => {
  beforeEach(() => {
    backgroundTasks.live.clear();
    backgroundTasks.superRuns.clear();
    useAgentSessionStore.setState({
      projectId: "p1",
      readSessionMarkers: {},
      selectedSessionId: null,
      messages: [],
      sessionDetailCache: {},
      childSessions: {},
    });
    useAutoResumeStore.setState({ online: true, loaded: true, items: {} });
    useShellStore.setState((state) => ({
      preferences: { ...state.preferences, sessionListDisplayMode: "preview" },
    }));
  });

  it("exposes a running row through its static, accessible status dot", () => {
    const { container } = render(
      <SessionTreeItem
        node={makeNode(makeSession({ status: "running" }))}
        isSelected={false}
        onSelect={noop}
        onToggleExpand={noop}
      />,
    );

    const row = container.querySelector(".session-list-item");
    const indicator = container.querySelector(".session-list-indicator > span");
    const expandControl = container.querySelector(".session-list-expand");
    const title = container.querySelector(".session-list-title");

    expect(row).toHaveAttribute("data-running", "true");
    expect(indicator?.classList.contains("session-list-dot--run")).toBe(true);
    expect(indicator).toHaveAccessibleName(/运行中|Running/);
    expect(container.querySelector(".loading-state-cell")).toBeNull();
    expect(expandControl).toBeNull();
    expect(title).toBeTruthy();
    
    
    expect(
      title!.compareDocumentPosition(indicator!) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("marks sessions that need user input", () => {
    const { container } = render(
      <SessionTreeItem
        node={makeNode(makeSession({ status: "waiting_input" }))}
        isSelected={false}
        onSelect={noop}
        onToggleExpand={noop}
      />,
    );

    expect(container.querySelector(".session-list-needs-input")).toHaveTextContent(
      "需要用户输入",
    );
  });

  it("labels a compacting session on its title and keeps the row active", () => {
    const session = makeSession({
      status: "completed",
      sessionMetadata: {
        contextCompaction: { id: "cmp", status: "running", startedAt: "", requestId: null },
      },
    });
    const { container } = render(
      <SessionTreeItem
        node={makeNode(session)}
        isSelected={false}
        onSelect={noop}
        onToggleExpand={noop}
      />,
    );

    expect(container.querySelector(".session-list-compacting")).toHaveTextContent(
      "压缩中",
    );
    
    expect(
      container.querySelector(".session-list-indicator .session-list-dot--run"),
    ).not.toBeNull();
    expect(container.querySelector(".session-list-item")).toHaveAttribute(
      "data-running",
      "true",
    );
    expect(container.querySelector(".bg-success")).toBeNull();
  });

  it("drops the compacting label once the bar settles", () => {
    const session = makeSession({
      status: "completed",
      sessionMetadata: {
        contextCompaction: { id: "cmp", status: "completed" },
      },
    });
    const { container } = render(
      <SessionTreeItem
        node={makeNode(session)}
        isSelected={false}
        onSelect={noop}
        onToggleExpand={noop}
      />,
    );

    expect(container.querySelector(".session-list-compacting")).toBeNull();
  });

  it("does not mark sessions that are not waiting for input", () => {
    const { container } = render(
      <SessionTreeItem
        node={makeNode(makeSession({ status: "running" }))}
        isSelected={false}
        onSelect={noop}
        onToggleExpand={noop}
      />,
    );

    expect(container.querySelector(".session-list-needs-input")).toBeNull();
  });

  it("marks a finished conversation whose subagents are still working", () => {
    const session = makeSession({
      status: "completed",
      childSessionIds: ["c1", "c2", "c3"],
    });
    useAgentSessionStore.setState({
      sessions: [session],
      readSessionMarkers: { [session.id]: session.updatedAt },
      childSessions: {
        [session.id]: [
          makeSession({ id: "c1", parentSessionId: session.id, status: "running" }),
          makeSession({ id: "c2", parentSessionId: session.id, status: "waiting_input" }),
          makeSession({ id: "c3", parentSessionId: session.id, status: "completed" }),
        ],
      },
    });
    const { container } = render(
      <SessionTreeItem
        node={makeNode(session)}
        isSelected={false}
        onSelect={noop}
        onToggleExpand={noop}
      />,
    );

    expect(container.querySelector(".session-list-subagents")).toHaveTextContent(
      "2 子代理运行中",
    );
    
    expect(container.querySelector(".loading-state-cell")).toBeNull();
  });

  it("keeps the title clean once every subagent settled", () => {
    const session = makeSession({ status: "completed", childSessionIds: ["c1"] });
    useAgentSessionStore.setState({
      sessions: [session],
      childSessions: {
        [session.id]: [
          makeSession({ id: "c1", parentSessionId: session.id, status: "completed" }),
        ],
      },
    });
    const { container } = render(
      <SessionTreeItem
        node={makeNode(session)}
        isSelected={false}
        onSelect={noop}
        onToggleExpand={noop}
      />,
    );

    expect(container.querySelector(".session-list-subagents")).toBeNull();
  });

  it("shows the run dot and the subagent badge side by side", () => {
    const session = makeSession({
      status: "running",
      childSessionIds: ["c1"],
      
      sessionMetadata: { runOrigin: "user" },
    });
    useAgentSessionStore.setState({
      sessions: [session],
      childSessions: {
        [session.id]: [
          makeSession({ id: "c1", parentSessionId: session.id, status: "running" }),
        ],
      },
    });
    const { container } = render(
      <SessionTreeItem
        node={makeNode(session)}
        isSelected={false}
        onSelect={noop}
        onToggleExpand={noop}
      />,
    );

    expect(
      container.querySelectorAll(".session-list-indicator .session-list-dot--run"),
    ).toHaveLength(1);
    expect(container.querySelector(".session-list-subagents")).toHaveTextContent(
      "1 子代理运行中",
    );
  });

  it("gives a row the agent drives a breathing background dot instead of the run dot", () => {
    const session = makeSession({
      status: "running",
      sessionMetadata: backgroundMetadata({ runOrigin: "agent" }),
    });
    const { container } = render(
      <SessionTreeItem
        node={makeNode(session)}
        isSelected={false}
        onSelect={noop}
        onToggleExpand={noop}
      />,
    );

    const row = container.querySelector(".session-list-item");
    const indicator = container.querySelector(".session-list-indicator");
    const dot = container.querySelector(".session-list-dot--background");

    expect(dot).toBeTruthy();
    expect(container.querySelector(".session-list-dot--run")).toBeNull();
    expect(row).not.toHaveAttribute("data-running");
    
    expect(indicator).not.toHaveAttribute("aria-hidden");
    expect(dot).toHaveAttribute("role", "img");
    expect(dot).toHaveAttribute("aria-label", "后台任务运行中");
    expect(dot).toHaveAttribute("title", "后台任务运行中");
  });

  it("reads a missing run origin as agent work, like the runtime does", () => {
    const session = makeSession({
      status: "running",
      sessionMetadata: backgroundMetadata(),
    });
    const { container } = render(
      <SessionTreeItem
        node={makeNode(session)}
        isSelected={false}
        onSelect={noop}
        onToggleExpand={noop}
      />,
    );

    expect(container.querySelector(".session-list-dot--background")).toBeTruthy();
    expect(container.querySelector(".session-list-item")).not.toHaveAttribute(
      "data-running",
    );
  });

  it("keeps the run dot for the round the user started", () => {
    const session = makeSession({
      status: "running",
      sessionMetadata: backgroundMetadata({ runOrigin: "user" }),
    });
    useAgentSessionStore.setState({ sessions: [session] });
    const { container } = render(
      <SessionTreeItem
        node={makeNode(session)}
        isSelected={false}
        onSelect={noop}
        onToggleExpand={noop}
      />,
    );

    expect(container.querySelector(".session-list-dot--run")).toBeTruthy();
    expect(container.querySelector(".session-list-dot--background")).toBeNull();
    expect(container.querySelector(".session-list-item")).toHaveAttribute(
      "data-running",
      "true",
    );
  });

  it("keeps the disconnected mark in front of background work", () => {
    useApiConnectivityStore.setState({ browserOnline: true, apiReachable: "unreachable" });
    const session = makeSession({
      status: "running",
      sessionMetadata: backgroundMetadata(),
    });
    const { container } = render(
      <SessionTreeItem
        node={makeNode(session)}
        isSelected={false}
        onSelect={noop}
        onToggleExpand={noop}
      />,
    );

    expect(
      container.querySelector('[aria-label="连接中断，状态待确认"]'),
    ).toBeTruthy();
    expect(container.querySelector(".session-list-dot--background")).toBeNull();
    useApiConnectivityStore.setState({ apiReachable: "reachable" });
  });

  it("breathes on a settled row whose run continues behind it", () => {
    const session = makeSession({
      status: "completed",
      sessionMetadata: backgroundMetadata({ runOrigin: "user" }),
    });
    useAgentSessionStore.setState({ sessions: [session] });
    const { container } = render(
      <SessionTreeItem
        node={makeNode(session)}
        isSelected={false}
        onSelect={noop}
        onToggleExpand={noop}
      />,
    );

    expect(container.querySelector(".session-list-dot--background")).toBeTruthy();
    
    expect(container.querySelector(".session-list-dot.bg-success")).toBeNull();
    expect(container.querySelector(".session-list-item")).not.toHaveAttribute(
      "data-running",
    );
  });

  it("breathes on a settled row whose second Super run is still in motion", () => {
    
    
    const session = makeSession({
      status: "completed",
      activeRunId: null,
      sessionMetadata: {
        mode: "super",
        runOrigin: "agent",
        superGraph: { ...superRun(), id: "super:sess-1:2" },
        superWorkspace: {
          sessionId: "sess-1",
          rev: 3,
          updatedAt: "2026-01-02T00:02:00Z",
          runs: [
            {
              ...superRun(),
              phase: "done",
              nodes: [
                { id: "verify", status: "completed" } as SuperGraph["nodes"][number],
              ],
            },
            {
              ...superRun(),
              id: "super:sess-1:2",
              nodes: [
                { id: "stop-unused-skill-mcp-fetch", status: "completed" } as SuperGraph["nodes"][number],
                { id: "revert-unneeded-mock-edit", status: "running" } as SuperGraph["nodes"][number],
              ],
            },
          ],
        },
      },
    });
    useAgentSessionStore.setState({ sessions: [session] });
    const { container } = render(
      <SessionTreeItem
        node={makeNode(session)}
        isSelected={false}
        onSelect={noop}
        onToggleExpand={noop}
      />,
    );

    expect(container.querySelector(".session-list-dot--background")).toBeTruthy();
    expect(container.querySelector(".session-list-item")).not.toHaveAttribute(
      "data-running",
    );
  });

  it("breathes on a settled row the answered index reports a live Super run for", () => {
    
    
    
    const session = makeSession({ status: "completed", activeRunId: null });
    useAgentSessionStore.setState({ sessions: [session] });
    backgroundTasks.superRuns.add(session.id);
    const { container } = render(
      <SessionTreeItem
        node={makeNode(session)}
        isSelected={false}
        onSelect={noop}
        onToggleExpand={noop}
      />,
    );

    const dot = container.querySelector(".session-list-dot--background");
    expect(dot).toBeTruthy();
    expect(dot).toHaveAttribute("aria-label", "后台任务运行中");
    
    expect(container.querySelector(".session-list-dot--auto-wake")).toBeNull();
  });

  it("breathes on a row that still runs a background task", () => {
    const session = makeSession({ status: "completed" });
    useAgentSessionStore.setState({ sessions: [session] });
    backgroundTasks.live.add(session.id);
    const { container } = render(
      <SessionTreeItem
        node={makeNode(session)}
        isSelected={false}
        onSelect={noop}
        onToggleExpand={noop}
      />,
    );

    const dot = container.querySelector(".session-list-dot--auto-wake");
    expect(dot).toBeTruthy();
    expect(container.querySelector(".session-list-dot--background")).toBeNull();
    expect(container.querySelector(".session-list-dot--run")).toBeNull();
    
    expect(dot).toHaveAttribute("aria-label", "已结束，后台任务运行中");
    expect(dot).toHaveAttribute("title", "已结束，后台任务运行中");
    expect(container.querySelector(".session-list-item")).not.toHaveAttribute(
      "data-running",
    );
  });

  it("settles the dot once the background task ends", () => {
    const session = makeSession({ status: "completed" });
    
    useAgentSessionStore.setState({
      sessions: [session],
      readSessionMarkers: { [session.id]: "2026-01-02T00:00:00Z" },
    });
    const settled = render(
      <SessionTreeItem
        node={makeNode(session)}
        isSelected={false}
        onSelect={noop}
        onToggleExpand={noop}
      />,
    );

    expect(settled.container.querySelector(".session-list-dot--auto-wake")).toBeNull();
    expect(settled.container.querySelector(".session-list-dot--background")).toBeNull();
    settled.unmount();

    backgroundTasks.live.add(session.id);
    const running = render(
      <SessionTreeItem
        node={makeNode(session)}
        isSelected={false}
        onSelect={noop}
        onToggleExpand={noop}
      />,
    );

    expect(running.container.querySelector(".session-list-dot--auto-wake")).toBeTruthy();
    expect(running.container.querySelector(".session-list-dot--background")).toBeNull();
  });

  it("keeps the breathing dot on a settled row the queue is not resuming", () => {
    const session = makeSession({
      status: "completed",
      sessionMetadata: backgroundMetadata({ runOrigin: "user" }),
    });
    useAgentSessionStore.setState({ sessions: [session] });
    const { container } = render(
      <SessionTreeItem
        node={makeNode(session)}
        isSelected={false}
        onSelect={noop}
        onToggleExpand={noop}
      />,
    );

    expect(container.querySelector(".session-list-auto-resume")).toBeNull();
    expect(container.querySelector(".session-list-dot--background")).toBeTruthy();
  });

  it("lets the restart indicator outrank the breathing dot on a settled row", () => {
    const session = makeSession({
      status: "completed",
      sessionMetadata: backgroundMetadata({ runOrigin: "user" }),
    });
    useAgentSessionStore.setState({ sessions: [session] });
    useAutoResumeStore.setState({ items: { [session.id]: autoResumeEntry() } });
    const { container } = render(
      <SessionTreeItem
        node={makeNode(session)}
        isSelected={false}
        onSelect={noop}
        onToggleExpand={noop}
      />,
    );

    expect(container.querySelector(".session-list-auto-resume")).toBeTruthy();
    
    expect(container.querySelector(".session-list-dot--background")).toBeNull();
    expect(container.querySelector(".session-list-indicator")).not.toHaveAttribute(
      "aria-hidden",
    );
  });

  it("lets the warning and danger dots outrank background work", () => {
    for (const [status, tone, readMarkers] of [
      ["waiting_input", ".bg-warning", {}],
      
      ["failed", ".bg-destructive", { "sess-1": "2026-01-01T00:00:00Z" }],
    ] as const) {
      const session = makeSession({ status, sessionMetadata: backgroundMetadata() });
      useAgentSessionStore.setState({ sessions: [session], readSessionMarkers: readMarkers });
      const { container, unmount } = render(
        <SessionTreeItem
          node={makeNode(session)}
          isSelected={false}
          onSelect={noop}
          onToggleExpand={noop}
        />,
      );

      expect(container.querySelector(tone)).toBeTruthy();
      expect(container.querySelector(".session-list-dot--background")).toBeNull();
      unmount();
    }
  });

  it("does not mark child rows, whose own status already says it", () => {
    const session = makeSession({
      id: "c1",
      parentSessionId: "sess-1",
      status: "running",
      childSessionIds: ["c2"],
    });
    useAgentSessionStore.setState({
      sessions: [session],
      childSessions: {
        [session.id]: [
          makeSession({ id: "c2", parentSessionId: session.id, status: "running" }),
        ],
      },
    });
    const { container } = render(
      <SessionTreeItem
        node={makeNode(session, 1)}
        isSelected={false}
        onSelect={noop}
        onToggleExpand={noop}
      />,
    );

    expect(container.querySelector(".session-list-subagents")).toBeNull();
  });

  it("leaves a completed session without a run dot or motion", () => {
    const { container } = render(
      <SessionTreeItem
        node={makeNode(makeSession({ status: "completed" }))}
        isSelected={false}
        onSelect={noop}
        onToggleExpand={noop}
      />,
    );

    expect(container.querySelector(".loading-state-cell")).toBeNull();
    expect(container.querySelector(".session-list-item")).not.toHaveAttribute(
      "data-running",
    );
  });

  it("marks a running child session with the same static dot", () => {
    const { container } = render(
      <SessionTreeItem
        node={makeNode(makeSession({ status: "running" }), 1)}
        isSelected={false}
        onSelect={noop}
        onToggleExpand={noop}
      />,
    );

    const indicator = container.querySelector(".session-list-indicator > span");

    expect(indicator?.classList.contains("session-list-dot--run")).toBe(true);
    expect(container.querySelector(".loading-state-cell")).toBeNull();
    expect(container.querySelector(".session-list-item")).toHaveAttribute(
      "data-running",
      "true",
    );
  });

  it("keeps completed sessions quiet by default and shows a dot after a new update", () => {
    const session = makeSession({ status: "completed" });
    useAgentSessionStore.setState({ sessions: [session] });
    const onSelect = (id: string) =>
      useAgentSessionStore.getState().markSessionRead(id);
    const { container, rerender } = render(
      <SessionTreeItem
        node={makeNode(session)}
        isSelected={false}
        onSelect={onSelect}
        onToggleExpand={noop}
      />,
    );
    expect(container.querySelector(".session-list-dot")).toBeNull();
    fireEvent.click(container.querySelector(".session-list-select")!);
    expect(container.querySelector(".session-list-dot")).toBeNull();
    expect(container.querySelector(".session-list-indicator")).not.toBeNull();
    expect(useAgentSessionStore.getState().readSessionMarkers[session.id]).toBe(
      session.updatedAt,
    );

    rerender(
      <SessionTreeItem
        node={makeNode({ ...session })}
        isSelected={false}
        onSelect={onSelect}
        onToggleExpand={noop}
      />,
    );
    expect(container.querySelector(".session-list-dot")).toBeNull();
    rerender(
      <SessionTreeItem
        node={makeNode({ ...session, updatedAt: "2026-01-03T00:00:00Z" })}
        isSelected={false}
        onSelect={onSelect}
        onToggleExpand={noop}
      />,
    );
    expect(container.querySelector(".session-list-dot")).not.toBeNull();
  });

  it("renders a red dot for an unread error and clears it once read", () => {
    const session = makeSession({ status: "completed" });
    useAgentSessionStore.setState({
      sessions: [session],
      readSessionMarkers: { [session.id]: session.updatedAt },
    });
    const { container, rerender } = render(
      <SessionTreeItem
        node={makeNode(session)}
        isSelected={false}
        onSelect={noop}
        onToggleExpand={noop}
      />,
    );
    
    expect(container.querySelector(".session-list-dot")).toBeNull();

    
    act(() =>
      useAgentSessionStore.setState({
        readSessionMarkers: { [session.id]: "2026-01-01T00:00:00Z" },
      }),
    );

    rerender(
      <SessionTreeItem
        node={makeNode({ ...session, status: "failed" })}
        isSelected={false}
        onSelect={noop}
        onToggleExpand={noop}
      />,
    );
    const dot = container.querySelector(".session-list-dot");
    expect(dot).not.toBeNull();
    expect(dot?.classList.contains("bg-destructive")).toBe(true);

    act(() =>
      useAgentSessionStore.setState({
        readSessionMarkers: { [session.id]: session.updatedAt },
      }),
    );
    expect(container.querySelector(".session-list-dot")).toBeNull();
  });

  it("keeps the running indicator after selection", () => {
    const session = makeSession();
    useAgentSessionStore.setState({ sessions: [session] });
    const { container } = render(
      <SessionTreeItem
        node={makeNode(session)}
        isSelected={false}
        onSelect={(id) => useAgentSessionStore.getState().markSessionRead(id)}
        onToggleExpand={noop}
      />,
    );
    fireEvent.click(container.querySelector(".session-list-select")!);
    expect(
      container.querySelectorAll(".session-list-indicator .session-list-dot--run"),
    ).toHaveLength(1);
    expect(container.querySelector(".session-list-item")).toHaveAttribute(
      "data-running",
      "true",
    );
  });

  it("renders a fork parent as a collapsible chip and a fork child as its own title", () => {
    const parent = makeSession({
      id: "parent",
      title: "Parent",
      status: "completed",
    });
    const forked = makeSession({
      id: "fork",
      title: "Parent (2)",
      status: "completed",
      sessionMetadata: { forkedFromSessionId: "parent" },
    });
    const node = makeNode(parent);
    node.children = [makeNode(forked, 1)];
    node.descendantSelected = true;
    const onToggleExpand = vi.fn();
    const { container } = render(
      <SessionTreeItem
        node={node}
        isSelected={false}
        onSelect={noop}
        onToggleExpand={onToggleExpand}
      />,
    );

    const chip = container.querySelector(".session-list-item--fork-parent");
    expect(chip).not.toBeNull();
    expect(chip).toHaveAttribute("data-descendant-active", "true");
    expect(container.querySelector(".session-list-preview-reveal")).toBeNull();
    expect(container.querySelector(".session-list-forks")).toBeNull();
    const expand = container.querySelector(".session-list-expand")!;
    expect(expand.getAttribute("aria-expanded")).toBe("true");
    fireEvent.click(expand);
    expect(onToggleExpand).toHaveBeenCalledWith("parent");

    const child = render(
      <SessionTreeItem
        node={makeNode(forked, 1)}
        isSelected={false}
        onSelect={noop}
        onToggleExpand={noop}
      />,
    );
    const row = child.container.querySelector(".session-list-item--child");
    expect(row).toHaveAttribute("data-fork", "true");
    
    
    expect(child.container.querySelector(".session-list-fork-mark")).toBeNull();
    expect(
      child.container
        .querySelector(".session-list-select")
        ?.getAttribute("aria-description"),
    ).toBe("分叉会话");
    
    expect(screen.getByText("Parent (2)")).toBeInTheDocument();
  });

  it("keeps selection separate from expand and delete actions", () => {
    const onSelect = vi.fn();
    const onDelete = vi.fn();
    const onToggleExpand = vi.fn();
    const node = makeNode(makeSession());
    node.children = [makeNode(makeSession({ id: "child" }), 1)];
    const { container } = render(
      <SessionTreeItem
        node={node}
        isSelected
        onSelect={onSelect}
        onDelete={onDelete}
        onToggleExpand={onToggleExpand}
      />,
    );
    fireEvent.click(container.querySelector(".session-list-expand")!);
    fireEvent.click(container.querySelector(".session-list-delete")!);
    fireEvent.click(screen.getByRole("menuitem", { name: "归档" }));
    expect(onToggleExpand).toHaveBeenCalledWith("sess-1");
    expect(onDelete).toHaveBeenCalledWith("sess-1");
    expect(onSelect).not.toHaveBeenCalled();
    const select = container.querySelector(".session-list-select")!;
    expect(select.getAttribute("aria-current")).toBe("true");
    fireEvent.click(select);
    expect(onSelect).toHaveBeenCalledWith("sess-1");
  });

  it("refuses to open a session the runtime cannot serve and labels why", () => {
    const onSelect = vi.fn();
    const { container } = render(
      <SessionTreeItem
        node={makeNode(makeSession({ status: "completed", unavailable: { kind: "import_failed" } }))}
        isSelected={false}
        onSelect={onSelect}
        onToggleExpand={noop}
      />,
    );

    const select = container.querySelector(".session-list-select")!;
    expect(select).toBeDisabled();
    fireEvent.click(select);
    expect(onSelect).not.toHaveBeenCalled();
    expect(screen.getByRole("img", { name: "导入失败，只能删除" })).toBeTruthy();
    expect(container.querySelector(".session-list-dot")).toBeNull();
  });

  it("offers repair for a damaged log and no other opening actions", () => {
    const onSessionAction = vi.fn();
    const node = makeNode(makeSession({ status: "completed", unavailable: { kind: "corrupt" } }));
    const { container } = render(
      <SessionTreeItem
        node={node}
        isSelected={false}
        onSelect={noop}
        onToggleExpand={noop}
        onDelete={noop}
        onSessionAction={onSessionAction}
      />,
    );

    expect(screen.getByRole("img", { name: "会话不可用" })).toBeTruthy();
    fireEvent.click(container.querySelector(".session-list-delete")!);
    expect(screen.queryByRole("menuitem", { name: "打开" })).toBeNull();
    expect(screen.queryByRole("menuitem", { name: "全量 Fork 新会话" })).toBeNull();
    fireEvent.click(screen.getByRole("menuitem", { name: "修复会话" }));
    expect(onSessionAction).toHaveBeenCalledWith("repair", node.session);
  });

  it("does not offer repair for a session that failed to import", () => {
    const { container } = render(
      <SessionTreeItem
        node={makeNode(makeSession({ status: "completed", unavailable: { kind: "import_failed" } }))}
        isSelected={false}
        onSelect={noop}
        onToggleExpand={noop}
        onDelete={noop}
        onSessionAction={noop}
      />,
    );

    fireEvent.click(container.querySelector(".session-list-delete")!);
    expect(screen.queryByRole("menuitem", { name: "修复会话" })).toBeNull();
    expect(screen.getByRole("menuitem", { name: "永久删除" })).toBeTruthy();
  });

  it("shows the latest conversation message and excludes tool output and injected prompts", () => {
    const message = (
      id: string,
      role: AgentRuntimeMessage["role"],
      content: string,
      metadata = {},
    ): AgentRuntimeMessage => ({
      id,
      role,
      content,
      metadata,
      sessionId: "sess-1",
      runId: null,
      stepId: null,
      createdAt: "2026-01-02T00:00:00Z",
    });
    useAgentSessionStore.setState({
      selectedSessionId: "sess-1",
      messages: [
        message("m1", "assistant", "已完成复核，\n  正在验证布局。"),
        message("m2", "tool", "internal tool output"),
        message("m3", "user", "internal prompt", {
          source: "system_injection",
        }),
        message("m4", "user", "latest user follow-up"),
      ],
    });
    const { container } = render(
      <SessionTreeItem
        node={makeNode(makeSession({ resultSummary: "older summary" }))}
        isSelected
        onSelect={noop}
        onToggleExpand={noop}
      />,
    );
    expect(container.querySelector(".session-list-preview")?.textContent).toBe(
      "已完成复核， 正在验证布局。",
    );
    expect(container.querySelector("time")).toBeNull();
  });

  it("uses the summary or task content when no messages have been loaded", () => {
    const { container, rerender } = render(
      <SessionTreeItem
        node={makeNode(makeSession({ resultSummary: "已完成布局优化" }))}
        isSelected={false}
        onSelect={noop}
        onToggleExpand={noop}
      />,
    );
    expect(container.querySelector(".session-list-preview")?.textContent).toBe(
      "已完成布局优化",
    );
    rerender(
      <SessionTreeItem
        node={makeNode(makeSession())}
        isSelected={false}
        onSelect={noop}
        onToggleExpand={noop}
      />,
    );
    expect(container.querySelector(".session-list-preview")?.textContent).toBe(
      "hello",
    );
  });

  it("hides ordinary previews in title-only mode while retaining search snippets", () => {
    useShellStore.setState((state) => ({
      preferences: { ...state.preferences, sessionListDisplayMode: "title" },
    }));
    const { container, rerender } = render(
      <SessionTreeItem
        node={makeNode(makeSession({ resultSummary: "摘要内容" }))}
        isSelected={false}
        onSelect={noop}
        onToggleExpand={noop}
      />,
    );
    expect(container.querySelector(".session-list-preview-reveal")).toHaveAttribute(
      "aria-hidden", "true",
    );
    expect(container.querySelector(".session-list-preview-reveal")).toHaveAttribute(
      "data-expanded", "false",
    );

    const preview = container.querySelector(".session-list-preview");
    act(() => useShellStore.getState().setSessionListDisplayMode("preview"));
    expect(container.querySelector(".session-list-preview-reveal")).toHaveAttribute(
      "data-expanded", "true",
    );
    expect(container.querySelector(".session-list-preview-reveal")).toHaveAttribute(
      "aria-hidden", "false",
    );
    expect(container.querySelector(".session-list-preview")).toBe(preview);

    act(() => useShellStore.getState().setSessionListDisplayMode("title"));
    expect(container.querySelector(".session-list-preview-reveal")).toHaveAttribute(
      "data-expanded", "false",
    );
    expect(container.querySelector(".session-list-preview-reveal")).toHaveAttribute(
      "aria-hidden", "true",
    );
    expect(container.querySelector(".session-list-preview")).toBe(preview);

    rerender(
      <SessionTreeItem
        node={{
          ...makeNode(makeSession()),
          searchSnippet: "匹配的摘要",
          searchQuery: "摘要",
        }}
        isSelected={false}
        onSelect={noop}
        onToggleExpand={noop}
      />,
    );
    expect(container.querySelector(".session-list-preview")?.textContent).toBe(
      "匹配的摘要",
    );
    expect(container.querySelector(".session-list-preview-reveal")).toHaveAttribute(
      "data-expanded", "true",
    );
    expect(container.querySelector(".session-list-preview-reveal")).toHaveAttribute(
      "aria-hidden", "false",
    );
  });
});
