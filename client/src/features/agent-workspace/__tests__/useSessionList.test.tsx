import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  fireEvent,
  render,
  renderHook,
  screen,
} from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import type { ReactNode } from "react";
import { agentRuntimeApi } from "../../../adapters/transport/agentRuntime";
import { SessionTimeGroups } from "../SessionTimeGroups";
import { ContextMenuProvider } from "../../../shared/ui/context-menu/ContextMenuProvider";
import type { AgentSession } from "../../../adapters/transport/agentRuntime";
import { useAgentSessionStore } from "../state/agentSessionStore";
import { useSessionList } from "../useSessionList";
import { useShellStore } from "../../../shared/state/shellStore";

function makeSession(overrides: Partial<AgentSession>): AgentSession {
  return {
    id: "s1",
    projectId: "p1",
    parentSessionId: null,
    childSessionIds: [],
    nodeId: null,
    profileId: "goal",
    status: "completed",
    title: null,
    prompt: "test",
    contextSnapshotId: null,
    thinkingMode: "standard",
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
    completedAt: null,
    resultSummary: null,
    blockedReason: null,
    skillIds: [],
    activeRunId: null,
    pendingResumeToken: null,
    sessionMetadata: null,
    ...overrides,
  };
}

const wrapper = ({ children }: { children: ReactNode }) => (
  <MemoryRouter>
    <ContextMenuProvider>{children}</ContextMenuProvider>
  </MemoryRouter>
);

describe("useSessionList", () => {
  beforeEach(() => {
    useAgentSessionStore.setState({
      projectId: "p1",
      sessions: [],
      refreshSessions: vi.fn(async () => {}),
      sessionListTotal: 0,
    });
  });

  it("lists root sessions only and keeps the group count aligned", () => {
    const parent = makeSession({
      id: "parent",
      profileId: "goal",
      createdAt: "2026-01-02T00:00:00Z",
      updatedAt: "2026-01-02T00:00:00Z",
    });
    const child = makeSession({
      id: "child",
      parentSessionId: "parent",
      profileId: "explorer",
      sessionMetadata: { mode: "plan" },
      updatedAt: "2026-01-03T00:00:00Z",
    });
    const older = makeSession({
      id: "older",
      profileId: "goal",
      createdAt: "2026-01-01T00:00:00Z",
      updatedAt: "2026-01-01T00:00:00Z",
    });
    useAgentSessionStore.setState({
      projectId: "p1",
      sessions: [older, parent, child],
    });

    const { result } = renderHook(
      () => useSessionList("zh", "sessions", "p1"),
      { wrapper },
    );

    const group = result.current.groups[0];
    expect(group.sessions.map((node) => node.session.id)).toEqual([
      "parent",
      "older",
    ]);
    expect(group.sessions).toHaveLength(group.count);
    expect(result.current.viewCounts.sessions).toBe(2);
  });

  it("nests a forked conversation under its source and collapses the chip", () => {
    const parent = makeSession({
      id: "parent",
      profileId: "goal",
      title: "Parent",
      createdAt: "2026-01-02T00:00:00Z",
      updatedAt: "2026-01-02T00:00:00Z",
    });
    const forked = makeSession({
      id: "fork",
      profileId: "goal",
      title: "Parent (2)",
      createdAt: "2026-01-03T00:00:00Z",
      updatedAt: "2026-01-03T00:00:00Z",
      sessionMetadata: { forkedFromSessionId: "parent" },
    });
    useAgentSessionStore.setState({
      projectId: "p1",
      sessions: [parent, forked],
    });

    const { result } = renderHook(
      () => useSessionList("zh", "sessions", "p1"),
      { wrapper },
    );

    const rows = () =>
      result.current.groups[0].sessions.map((node) => [
        node.session.id,
        node.depth,
      ]);
    expect(rows()).toEqual([
      ["parent", 0],
      ["fork", 1],
    ]);
    expect(result.current.groups[0].count).toBe(2);

    act(() => result.current.toggleExpand("parent"));
    expect(rows()).toEqual([["parent", 0]]);
    expect(result.current.groups[0].count).toBe(1);
  });

  it("keeps the open fork visible when its chip is collapsed", () => {
    const parent = makeSession({
      id: "parent",
      profileId: "goal",
      createdAt: "2026-01-02T00:00:00Z",
    });
    const forked = makeSession({
      id: "fork",
      profileId: "goal",
      createdAt: "2026-01-03T00:00:00Z",
      sessionMetadata: { forkedFromSessionId: "parent" },
    });
    useAgentSessionStore.setState({
      projectId: "p1",
      sessions: [parent, forked],
    });
    const openForkWrapper = ({ children }: { children: ReactNode }) => (
      <MemoryRouter initialEntries={["/projects/p1/sessions?session=fork"]}>
        <ContextMenuProvider>{children}</ContextMenuProvider>
      </MemoryRouter>
    );

    const { result } = renderHook(
      () => useSessionList("zh", "sessions", "p1"),
      { wrapper: openForkWrapper },
    );
    act(() => result.current.toggleExpand("parent"));

    expect(
      result.current.groups[0].sessions.map((node) => node.session.id),
    ).toEqual(["parent", "fork"]);
  });

  it("lists a session Flow opened for a thread", () => {
    const flowSession = makeSession({
      id: "ars_flow_route-1",
      profileId: "synax",
      prompt: "排查一下登录失败",
      sessionMetadata: {
        flow: { channelId: "c1", threadId: "t1", agentId: "a1" },
      },
    });
    useAgentSessionStore.setState({
      projectId: "p1",
      sessions: [flowSession],
    });

    const { result } = renderHook(
      () => useSessionList("zh", "sessions", "p1"),
      { wrapper },
    );

    expect(
      result.current.groups.flatMap((group) =>
        group.sessions.map((node) => node.session.id),
      ),
    ).toEqual(["ars_flow_route-1"]);
    expect(result.current.viewCounts.sessions).toBe(1);
  });

  it("leaves a flow member's channel conversation to the flow seat, keeping the tasks it runs", () => {
    useAgentSessionStore.setState({
      projectId: "p1",
      sessions: [
        makeSession({
          id: "ars_flow_member_a1_1",
          profileId: "synax",
          prompt: "阿澈 · 主线",
          sessionMetadata: { flow: { role: "member", channelId: "c1", agentId: "a1" } },
        }),
        makeSession({
          id: "ars_flow_task-1",
          profileId: "synax",
          prompt: "修复登录",
          sessionMetadata: { flow: { role: "executor", channelId: "c1", threadId: "t1", agentId: "a1" } },
        }),
      ],
    });

    const { result } = renderHook(
      () => useSessionList("zh", "sessions", "p1"),
      { wrapper },
    );

    expect(
      result.current.groups.flatMap((group) =>
        group.sessions.map((node) => node.session.id),
      ),
    ).toEqual(["ars_flow_task-1"]);
    expect(result.current.viewCounts.sessions).toBe(1);
  });

  it("moves a row when the user writes again, not when a run lands a step", () => {
    vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-10-03T12:00:00Z"));
    const older = makeSession({
      id: "older",
      profileId: "goal",
      createdAt: "2026-01-01T00:00:00Z",
      updatedAt: "2026-01-01T00:00:00Z",
    });
    const newer = makeSession({
      id: "newer",
      profileId: "goal",
      createdAt: "2026-01-02T00:00:00Z",
      updatedAt: "2026-01-02T00:00:00Z",
    });
    useAgentSessionStore.setState({ projectId: "p1", sessions: [older, newer] });

    const { result } = renderHook(
      () => useSessionList("zh", "sessions", "p1"),
      { wrapper },
    );
    const ids = () =>
      result.current.groups.flatMap((group) =>
        group.sessions.map((node) => node.session.id),
      );
    expect(ids()).toEqual(["newer", "older"]);

    
    act(() => {
      useAgentSessionStore.setState({
        sessions: [
          {
            ...older,
            status: "running",
            activeRunId: "run-1",
            updatedAt: "2026-09-09T00:00:00Z",
          },
          newer,
        ],
      });
    });
    expect(ids()).toEqual(["newer", "older"]);

    
    act(() => {
      useAgentSessionStore.setState({
        sessions: [
          {
            ...older,
            status: "running",
            activeRunId: "run-1",
            updatedAt: "2026-10-03T10:00:00Z",
            lastUserMessageAt: "2026-10-03T10:00:00Z",
          },
          newer,
        ],
      });
    });
    expect(ids()).toEqual(["older", "newer"]);
    
    expect(result.current.groups.map((group) => group.key)).toEqual(["sessions"]);
    expect(
      result.current.groups[0].sessions.map((node) => node.session.id),
    ).toEqual(["older", "newer"]);
    vi.restoreAllMocks();
  });
});

function List() {
  const list = useSessionList("zh", "sessions", "p1");
  return (
    <SessionTimeGroups
      groups={list.groups}
      selectedId={null}
      hideGroupHeaders={!list.hasPinned}
      isLoadingMore={false}
      hasMore={false}
      onSelect={list.select}
      onToggleGroup={list.toggleGroup}
      onToggleExpand={list.toggleExpand}
      onLoadMore={list.loadMore}
      onDelete={list.deleteSession}
      onTogglePin={list.togglePin}
    />
  );
}

describe("pinned session sections", () => {
  afterEach(() => vi.restoreAllMocks());
  beforeEach(() => {
    vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-10-03T12:00:00Z"));
    useAgentSessionStore.setState({
      projectId: "p1",
      sessionListTotal: 2,
      refreshSessions: vi.fn(async () => {}),
      sessions: [
        makeSession({ id: "new", title: "普通测试", updatedAt: "2026-01-03" }),
        makeSession({
          id: "old",
          title: "置顶测试",
          sessionMetadata: { pinned: true },
        }),
      ],
    });
  });

  it("keeps ordinary sessions open, collapses only pins, and hides headers after the last unpin", () => {
    const { container } = render(<List />, { wrapper });
    const headers = () =>
      Array.from(
        container.querySelectorAll<HTMLButtonElement>(
          ".session-list-section-toggle",
        ),
      );
    expect(headers().map((button) => button.textContent)).toEqual([
      "置顶· 1",
    ]);
    expect(
      container.querySelectorAll(".session-list-section--separated"),
    ).toHaveLength(1);
    expect(container.querySelectorAll(".session-list-pin, .lucide-pin")).toHaveLength(0);
    
    expect(
      container.querySelectorAll(".session-list-section-label"),
    ).toHaveLength(0);
    fireEvent.click(headers()[0]);
    expect(headers()[0].getAttribute("aria-expanded")).toBe("false");
    expect(screen.getByText("普通测试")).toBeVisible();
    expect(
      document.getElementById(headers()[0].getAttribute("aria-controls")!),
    ).toHaveAttribute("inert");
    expect(screen.getByText("置顶测试")).toBeInTheDocument();
    expect(screen.getByText("普通测试")).toBeVisible();
    expect(headers()[0]).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(headers()[0]);
    expect(headers()[0]).toHaveAttribute("aria-expanded", "true");
    act(() =>
      useAgentSessionStore.setState((state) => ({
        sessions: state.sessions.map((session) => ({
          ...session,
          sessionMetadata: { pinned: false },
        })),
      })),
    );
    expect(headers()).toHaveLength(0);
    expect(
      container.querySelector(".session-list-section--separated"),
    ).toBeNull();
    expect(container.querySelector("[inert]")).toBeNull();
    expect(container.querySelectorAll(".session-list-item")).toHaveLength(2);
  });

  it("pins and unpins from the row menu without opening the session", async () => {
    const pin = vi
      .spyOn(agentRuntimeApi, "setSessionPinned")
      .mockImplementation(async (id, pinned) => ({
        session: makeSession({ id, sessionMetadata: { pinned } }),
      }));
    useAgentSessionStore.setState({ sessionListOffset: 40 });
    const { container } = render(<List />, { wrapper });
    try {
      const row = screen.getByText("普通测试").closest(".session-list-item")!;
      fireEvent.click(row.querySelector(".session-list-delete")!);
      await act(async () =>
        fireEvent.click(
          screen.getByRole("menuitem", { name: /^(置顶|取消置顶)$/ }),
        ),
      );
      expect(pin).toHaveBeenCalledWith("new", true);
      expect(useAgentSessionStore.getState().sessionListOffset).toBe(0);
      expect(container.querySelectorAll(".session-list-pin, .lucide-pin")).toHaveLength(0);
      expect(container.querySelector(".session-list-section-toggle")).toHaveTextContent("置顶· 2");
      const pinnedRow = screen
        .getByText("普通测试")
        .closest(".session-list-item")!;
      fireEvent.click(pinnedRow.querySelector(".session-list-delete")!);
      await act(async () =>
        fireEvent.click(
          screen.getByRole("menuitem", { name: /^(置顶|取消置顶)$/ }),
        ),
      );
      expect(pin).toHaveBeenLastCalledWith("new", false);
      expect(container.querySelectorAll(".session-list-pin, .lucide-pin")).toHaveLength(0);
      expect(container.querySelector(".session-list-section-toggle")).toHaveTextContent("置顶· 1");
      expect(
        useAgentSessionStore.getState().refreshSessions,
      ).toHaveBeenCalledTimes(2);
    } finally {
      pin.mockRestore();
    }
  });

  it("seats a pinned fork at the top instead of under its source", () => {
    useAgentSessionStore.setState({
      projectId: "p1",
      sessionListTotal: 2,
      refreshSessions: vi.fn(async () => {}),
      sessions: [
        makeSession({ id: "parent", title: "来源会话" }),
        makeSession({
          id: "fork",
          title: "来源会话 (2)",
          sessionMetadata: { forkedFromSessionId: "parent", pinned: true },
        }),
      ],
    });

    const { result } = renderHook(
      () => useSessionList("zh", "sessions", "p1"),
      { wrapper },
    );

    expect(result.current.groups.map((group) => group.key)).toEqual([
      "pinned:sessions",
      "sessions",
    ]);
    expect(
      result.current.groups[0].sessions.map((node) => node.session.id),
    ).toEqual(["fork"]);
    expect(
      result.current.groups[1].sessions.map((node) => node.session.id),
    ).toEqual(["parent"]);
  });

  it("does not apply a pin when saving fails", async () => {
    const pin = vi
      .spyOn(agentRuntimeApi, "setSessionPinned")
      .mockRejectedValue(new Error("offline"));
    const { result } = renderHook(
      () => useSessionList("zh", "sessions", "p1"),
      { wrapper },
    );
    try {
      await expect(result.current.togglePin("new")).rejects.toThrow("offline");
      expect(
        result.current.groups[0].sessions.map((node) => node.session.id),
      ).toEqual(["old"]);
      expect(
        useAgentSessionStore.getState().refreshSessions,
      ).not.toHaveBeenCalled();
    } finally {
      pin.mockRestore();
    }
  });
});

describe("forked conversations", () => {
  beforeEach(() => {
    useAgentSessionStore.setState({
      projectId: "p1",
      sessionListTotal: 2,
      sessionListOffset: 0,
      refreshSessions: vi.fn(async () => {}),
      sessions: [
        makeSession({
          id: "parent",
          title: "来源会话",
          createdAt: "2026-01-02T00:00:00Z",
        }),
        makeSession({
          id: "fork",
          title: "来源会话 (2)",
          createdAt: "2026-01-03T00:00:00Z",
          sessionMetadata: { forkedFromSessionId: "parent" },
        }),
      ],
    });
  });

  it("paints the source as a chip with the fork one level below", () => {
    const { container } = render(<List />, { wrapper });
    const rows = container.querySelectorAll(".session-list-item");
    expect(rows).toHaveLength(2);
    expect(rows[0]).toHaveClass("session-list-item--fork-parent");
    expect(rows[0].querySelector(".session-list-forks")).toBeNull();
    expect(rows[1]).toHaveClass("session-list-item--child");
    expect(rows[1]).toHaveAttribute("data-fork", "true");

    fireEvent.click(rows[0].querySelector(".session-list-expand")!);
    expect(container.querySelectorAll(".session-list-item")).toHaveLength(1);
    expect(
      container.querySelector(".session-list-item--fork-parent"),
    ).not.toBeNull();
  });
});

describe("session row repeat clicks", () => {
  const selectedRowWrapper = ({ children }: { children: ReactNode }) => (
    <MemoryRouter initialEntries={["/projects/p1/sessions?session=new"]}>
      <ContextMenuProvider>{children}</ContextMenuProvider>
    </MemoryRouter>
  );

  beforeEach(() => {
    useAgentSessionStore.setState({
      projectId: "p1",
      sessions: [makeSession({ id: "new", title: "普通测试" })],
      sessionListTotal: 1,
      refreshSessions: vi.fn(async () => {}),
      panelOpen: true,
      selectedSessionId: "new",
      detailError: null,
      detailLoading: false,
      detailRefreshing: false,
    });
  });

  it("does not rebuild the transcript when the open row is clicked again", () => {
    const listMessages = vi
      .spyOn(agentRuntimeApi, "listMessages")
      .mockImplementation(() => new Promise(() => {}));
    try {
      const { result } = renderHook(
        () => useSessionList("zh", "sessions", "p1"),
        { wrapper: selectedRowWrapper },
      );
      expect(result.current.selectedId).toBe("new");

      act(() => {
        result.current.select("new");
        result.current.select("new");
      });

      expect(listMessages).not.toHaveBeenCalled();
      expect(useAgentSessionStore.getState().detailLoading).toBe(false);
      expect(useAgentSessionStore.getState().detailRefreshing).toBe(false);
    } finally {
      listMessages.mockRestore();
    }
  });

  it("reopens the panel for the row that already matches the URL", () => {
    useAgentSessionStore.setState({ panelOpen: false, selectedSessionId: null });
    const openPanel = vi.spyOn(useAgentSessionStore.getState(), "openPanel");
    try {
      const { result } = renderHook(
        () => useSessionList("zh", "sessions", "p1"),
        { wrapper: selectedRowWrapper },
      );

      act(() => result.current.select("new"));

      expect(openPanel).toHaveBeenCalledWith("new");
    } finally {
      openPanel.mockRestore();
    }
  });
});

function ClusteredList() {
  const list = useSessionList("zh", "sessions", "p1");
  return (
    <SessionTimeGroups
      groups={list.groups}
      selectedId={null}
      isLoadingMore={false}
      hasMore={false}
      onSelect={list.select}
      onToggleGroup={list.toggleGroup}
      onToggleExpand={list.toggleExpand}
      onLoadMore={list.loadMore}
      onDelete={list.deleteSession}
      onTogglePin={list.togglePin}
    />
  );
}

describe("intent clustered sections", () => {
  beforeEach(() => {
    vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-10-03T12:00:00Z"));
    useShellStore.setState((state) => ({
      preferences: { ...state.preferences, sessionListClusterByIntent: true },
    }));
    useAgentSessionStore.setState({
      projectId: "p1",
      sessionListTotal: 3,
      refreshSessions: vi.fn(async () => {}),
      sessions: [
        makeSession({
          id: "fix",
          title: "修复登录",
          updatedAt: "2026-01-03",
          sessionMetadata: { intentCategory: "缺陷修复" },
        }),
        makeSession({
          id: "ask",
          title: "澄清需求",
          updatedAt: "2026-01-02",
          sessionMetadata: { intentCategory: "需求澄清" },
        }),
        makeSession({ id: "loose", title: "杂项", updatedAt: "2026-01-01" }),
      ],
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    act(() =>
      useShellStore.setState((state) => ({
        preferences: { ...state.preferences, sessionListClusterByIntent: false },
      })),
    );
  });

  it("gives every category its own collapse toggle", () => {
    const { container } = render(<ClusteredList />, { wrapper });
    const headers = () =>
      Array.from(
        container.querySelectorAll<HTMLButtonElement>(
          ".session-list-section-toggle",
        ),
      );
    expect(headers().map((button) => button.textContent)).toEqual([
      "缺陷修复· 1",
      "需求澄清· 1",
      "未分类· 1",
    ]);

    fireEvent.click(headers()[1]);

    expect(headers()[1]).toHaveAttribute("aria-expanded", "false");
    expect(
      document.getElementById(headers()[1].getAttribute("aria-controls")!),
    ).toHaveAttribute("inert");
    expect(headers()[0]).toHaveAttribute("aria-expanded", "true");
  });
});
