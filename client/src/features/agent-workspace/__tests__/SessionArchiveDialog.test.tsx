import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type {
  AgentSession,
  InactiveArchiveCandidate,
} from "../../../adapters/transport/agentRuntime";
import { useShellStore } from "../../../shared/state/shellStore";
import { SessionArchiveDialog } from "../SessionArchiveDialog";

const api = vi.hoisted(() => ({ list: vi.fn(), clear: vi.fn() }));
vi.mock("../../../adapters/transport/agentRuntime", () => ({
  agentRuntimeApi: {
    listInactiveArchiveCandidates: api.list,
    clearInactiveSessions: api.clear,
  },
}));

const DAY = 24 * 60 * 60 * 1000;
const noop = () => {};

function makeCandidate(
  id: string,
  title: string,
  daysAgo: number,
  subtreeSize = 1,
): InactiveArchiveCandidate {
  const at = new Date(Date.now() - daysAgo * DAY).toISOString();
  const session: AgentSession = {
    id,
    projectId: "p1",
    parentSessionId: null,
    childSessionIds: [],
    nodeId: null,
    profileId: "synax",
    status: "completed",
    title,
    prompt: "",
    contextSnapshotId: null,
    thinkingMode: "standard",
    createdAt: at,
    updatedAt: at,
    lastUserMessageAt: at,
    completedAt: null,
    resultSummary: null,
    blockedReason: null,
    skillIds: [],
    activeRunId: null,
    pendingResumeToken: null,
    model: null,
  };
  return { session, subtreeSize, lastActivityAt: at };
}

function renderDialog(overrides: Partial<React.ComponentProps<typeof SessionArchiveDialog>> = {}) {
  return render(
    <SessionArchiveDialog
      open
      projectId="p1"
      onClose={noop}
      onArchived={noop}
      {...overrides}
    />,
  );
}

beforeEach(() => {
  useShellStore.setState((state) => ({
    preferences: { ...state.preferences, locale: "zh" },
  }));
  api.list.mockReset();
  api.clear.mockReset();
});

describe("inactive session archive dialog", () => {
  it("lists only what the selected day cutoff covers", async () => {
    api.list.mockResolvedValue({
      ok: true,
      totalCount: 4,
      items: [
        makeCandidate("today", "一天前的会话", 1),
        makeCandidate("five", "五天前的会话", 5),
        makeCandidate("ten", "十天前的会话", 10),
        makeCandidate("forty", "四十天前的会话", 40),
      ],
    });

    renderDialog();

    expect(
      await screen.findByRole("heading", { name: "归档不活跃会话" }),
    ).toBeInTheDocument();
    expect(screen.getByText("十天前的会话")).toBeInTheDocument();
    expect(screen.queryByText("五天前的会话")).toBeNull();
    expect(screen.queryByText("一天前的会话")).toBeNull();
    expect(await screen.findByText("已选 2 / 2 个会话")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "3 天前" }));
    expect(screen.getByText("五天前的会话")).toBeInTheDocument();
    expect(screen.queryByText("一天前的会话")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "30 天前" }));
    expect(screen.queryByText("十天前的会话")).toBeNull();
    expect(screen.getByText("四十天前的会话")).toBeInTheDocument();
  });

  it("archives each confirmed conversation and reports the synced progress", async () => {
    api.list.mockResolvedValue({
      ok: true,
      totalCount: 2,
      items: [
        makeCandidate("ten", "十天前的会话", 10),
        makeCandidate("forty", "四十天前的会话", 40, 3),
      ],
    });
    api.clear.mockImplementation(
      async (_projectId: string, options: { sessionIds: string[] }) => ({
        ok: true,
        archivedBatchCount: 1,
        archivedCount: 1,
        archivedSessionIds: options.sessionIds,
      }),
    );
    const onArchived = vi.fn();
    const onClose = vi.fn();

    renderDialog({ onArchived, onClose });

    await screen.findByText("已选 2 / 2 个会话");
    expect(screen.getByText("含 2 个子会话")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "归档 2 个会话" }));

    await waitFor(() => expect(api.clear).toHaveBeenCalledTimes(2));
    expect(api.clear).toHaveBeenCalledWith(
      "p1",
      expect.objectContaining({ sessionIds: ["ten"] }),
    );
    expect(api.clear).toHaveBeenCalledWith(
      "p1",
      expect.objectContaining({ sessionIds: ["forty"] }),
    );
    await waitFor(() =>
      expect(onArchived).toHaveBeenCalledWith(["ten", "forty"]),
    );
    expect(onClose).toHaveBeenCalled();
  });

  it("archives only the rows the user keeps checked", async () => {
    api.list.mockResolvedValue({
      ok: true,
      totalCount: 2,
      items: [
        makeCandidate("ten", "十天前的会话", 10),
        makeCandidate("forty", "四十天前的会话", 40),
      ],
    });
    api.clear.mockImplementation(
      async (_projectId: string, options: { sessionIds: string[] }) => ({
        ok: true,
        archivedBatchCount: 1,
        archivedCount: 1,
        archivedSessionIds: options.sessionIds,
      }),
    );

    renderDialog();

    await screen.findByText("已选 2 / 2 个会话");
    fireEvent.click(screen.getByRole("checkbox", { name: /^十天前的会话/ }));
    expect(screen.getByText("已选 1 / 2 个会话")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "归档 1 个会话" }));
    await waitFor(() => expect(api.clear).toHaveBeenCalledTimes(1));
    expect(api.clear).toHaveBeenCalledWith(
      "p1",
      expect.objectContaining({ sessionIds: ["forty"] }),
    );
  });

  it("keeps the dialog open and lists the failures", async () => {
    api.list.mockResolvedValue({
      ok: true,
      totalCount: 1,
      items: [makeCandidate("ten", "十天前的会话", 10)],
    });
    api.clear.mockRejectedValue(new Error("runtime offline"));
    const onClose = vi.fn();

    renderDialog({ onClose });

    await screen.findByText("已选 1 / 1 个会话");
    fireEvent.click(screen.getByRole("button", { name: "归档 1 个会话" }));

    expect(await screen.findByText(/1 个会话未能归档/)).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
  });
});
