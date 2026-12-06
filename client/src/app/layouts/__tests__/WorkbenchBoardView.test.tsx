import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { requestFlowOpen } from "../../../features/flow/attach/flow-open-target";
import { useFlowStore } from "../../../features/flow/data/flow-store";
import type { WorkbenchBoardCard } from "../../../features/agent-workspace/workbenchBoardItems";
import { WorkbenchBoardView } from "../WorkbenchBoardView";

vi.mock("../../../features/flow/attach/flow-open-target", () => ({
  requestFlowOpen: vi.fn(),
}));

const threadCard: WorkbenchBoardCard = {
  id: "thread:th1",
  column: "waiting",
  title: "Need confirm",
  note: "Ada · #design",
  href: "/flow?channel=g1",
  kind: "thread",
  channelId: "g1",
  threadId: "th1",
  ownerName: "Ada",
  ownerAgentId: "ada",
  ownerHue: 262,
  updatedAt: "2026-11-18T00:00:00.000Z",
};

const sessionCard: WorkbenchBoardCard = {
  id: "session:s1",
  column: "working",
  title: "Session A",
  note: "",
  href: "/projects/p/sessions?session=s1",
  kind: "session",
  sessionId: "s1",
  updatedAt: "2026-11-18T00:00:00.000Z",
};

function Location() {
  const location = useLocation();
  return <output data-testid="location">{location.pathname + location.search}</output>;
}

function mount(cards: WorkbenchBoardCard[], entry = "/flow?view=board") {
  return render(
    <MemoryRouter initialEntries={[entry]}>
      <Location />
      <WorkbenchBoardView cards={cards} />
    </MemoryRouter>,
  );
}

beforeEach(() => {
  vi.mocked(requestFlowOpen).mockReset();
  useFlowStore.setState(useFlowStore.getInitialState());
});

afterEach(() => {
  cleanup();
  useFlowStore.setState(useFlowStore.getInitialState());
});

describe("WorkbenchBoardView", () => {
  it("opens a thread card in conversation and never routes to /kanban", () => {
    const setActiveChannel = vi.fn();
    const setDrawer = vi.fn();
    useFlowStore.setState({ setActiveChannel, setDrawer });
    mount([threadCard, sessionCard]);

    expect(
      screen.getByRole("button", { name: /Need confirm/ }).querySelector('[data-testid="q-avatar"]'),
    ).toHaveAttribute("data-seed", "ada");
    expect(
      screen.getByRole("button", { name: /Session A/ }).querySelector('[data-testid="q-avatar"]'),
    ).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: /Need confirm/ }));

    expect(requestFlowOpen).toHaveBeenCalledWith({ channelId: "g1" });
    expect(setActiveChannel).toHaveBeenCalledWith("g1");
    expect(setDrawer).toHaveBeenCalledWith({
      open: true,
      threadId: "th1",
      tab: "threads",
    });
    expect(screen.getByTestId("location")).toHaveTextContent("/flow?channel=g1");
    expect(screen.getByTestId("location")).not.toHaveTextContent("view=board");
    expect(screen.getByTestId("location")).not.toHaveTextContent("kanban");
  });

  it("opens a session card on the session conversation path", () => {
    mount([sessionCard], "/projects/p/sessions?session=other&view=board");
    fireEvent.click(screen.getByRole("button", { name: /Session A/ }));
    expect(requestFlowOpen).not.toHaveBeenCalled();
    expect(screen.getByTestId("location")).toHaveTextContent(
      "/projects/p/sessions?session=s1",
    );
    expect(screen.getByTestId("location")).not.toHaveTextContent("view=board");
    expect(screen.getByTestId("location")).not.toHaveTextContent("kanban");
  });
});
