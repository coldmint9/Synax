import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import type { AgentSession } from "../../../adapters/transport/agentRuntime";
import { ContextMenuProvider } from "../../../shared/ui/context-menu/ContextMenuProvider";
import { useShellStore } from "../../../shared/state/shellStore";
import type { ProjectSummary } from "../../../shared/state/shellStore";
import { PinnedSessionSection } from "../PinnedSessionSection";

const seat = vi.hoisted(() => ({
  rows: [] as unknown[],
  unpin: vi.fn(async () => {}),
}));

vi.mock("../usePinnedSessions", () => ({
  usePinnedSessions: () => ({
    sessions: seat.rows,
    isLoading: false,
    refresh: async () => {},
    unpin: seat.unpin,
  }),
}));

function makeSession(overrides: Partial<AgentSession>): AgentSession {
  return {
    id: "s1",
    projectId: "a",
    parentSessionId: null,
    childSessionIds: [],
    nodeId: null,
    profileId: "goal",
    status: "completed",
    title: null,
    prompt: "先看置顶",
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
    sessionMetadata: { pinned: true },
    ...overrides,
  };
}

const project = (id: string, name: string): ProjectSummary =>
  ({ id, name, status: "healthy" }) as ProjectSummary;
const projects = [project("a", "Alpha"), project("b", "Beta")];

const wrapper = ({ children }: { children: React.ReactNode }) => (
  <MemoryRouter>
    <ContextMenuProvider>{children}</ContextMenuProvider>
  </MemoryRouter>
);

const renderSeat = (onSelect = vi.fn()) =>
  render(
    <PinnedSessionSection
      projects={projects}
      listView="sessions"
      selectedId={null}
      onSelect={onSelect}
    />,
    { wrapper },
  );

const rowsContainer = (container: HTMLElement) =>
  container.querySelector<HTMLElement>(".session-list-section-content")!;

beforeEach(() => {
  seat.rows = [];
  seat.unpin.mockClear();
  window.localStorage.clear();
  useShellStore.setState((state) => ({
    preferences: {
      ...state.preferences,
      locale: "zh",
      sessionListDisplayMode: "title",
    },
  }));
});

describe("pinned session seat", () => {
  it("stays out of the rail while nothing is pinned", () => {
    const { container } = renderSeat();

    expect(container.querySelector(".workspace-sidebar__pinned")).toBeNull();
  });

  it("keeps the row to its own title, whichever workspace it came from", () => {
    seat.rows = [
      makeSession({ id: "a1", projectId: "a", title: "Alpha 的置顶" }),
      makeSession({ id: "b1", projectId: "b", title: "Beta 的置顶" }),
    ];
    const { container } = renderSeat();

    expect(
      container.querySelector(".workspace-sidebar__seat-label"),
    ).toHaveTextContent("置顶· 2");
    expect(screen.getByText("Alpha 的置顶")).toBeInTheDocument();
    expect(screen.getByText("Beta 的置顶")).toBeInTheDocument();
    
    expect(screen.queryByText("Alpha")).toBeNull();
    expect(screen.queryByText("Beta")).toBeNull();
  });

  it("collapses and expands as one disclosure", () => {
    seat.rows = [makeSession({ id: "a1", title: "Alpha 的置顶" })];
    const { container } = renderSeat();

    const toggle = container.querySelector(".workspace-sidebar__seat-label")!;
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(rowsContainer(container)).not.toHaveAttribute("data-collapsed");

    fireEvent.click(toggle);

    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(rowsContainer(container)).toHaveAttribute("data-collapsed", "true");
    expect(window.localStorage.getItem("synax-pinned-seat-collapsed")).toBe("1");

    fireEvent.click(toggle);

    expect(rowsContainer(container)).not.toHaveAttribute("data-collapsed");
    expect(window.localStorage.getItem("synax-pinned-seat-collapsed")).toBe("0");
  });

  it("remembers the disclosure state across mounts", () => {
    seat.rows = [makeSession({ id: "a1", title: "Alpha 的置顶" })];
    window.localStorage.setItem("synax-pinned-seat-collapsed", "1");
    const { container } = renderSeat();

    expect(
      container.querySelector(".workspace-sidebar__seat-label"),
    ).toHaveAttribute("aria-expanded", "false");
    expect(rowsContainer(container)).toHaveAttribute("data-collapsed", "true");
  });

  it("opens the row instead of treating the seat as a place of its own", () => {
    const row = makeSession({ id: "a1", title: "Alpha 的置顶" });
    seat.rows = [row];
    const onSelect = vi.fn();
    renderSeat(onSelect);

    fireEvent.click(screen.getByText("Alpha 的置顶"));

    expect(onSelect).toHaveBeenCalledWith(row);
  });

  it("unpins from the row's own menu, which is the only action the seat offers", async () => {
    seat.rows = [makeSession({ id: "a1", title: "Alpha 的置顶" })];
    const { container } = renderSeat();

    fireEvent.click(container.querySelector(".session-list-delete")!);
    fireEvent.click(screen.getByRole("menuitem", { name: "取消置顶" }));

    expect(seat.unpin).toHaveBeenCalledWith("a1");
  });
});
