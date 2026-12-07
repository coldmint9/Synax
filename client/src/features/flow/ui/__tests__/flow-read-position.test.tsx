import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useFlowStore } from "../../data/flow-store";
import { flowApi } from "../../../../adapters/transport/flow";
import type { FlowThread } from "../../data/flow-types";

const HEAD = 3;

const channel = { id: "c1", projectId: "p1", kind: "direct", name: "阿澈", memberCap: 5, headSeq: HEAD, createdAt: "" };

function summary(unread: number) {
  return {
    channelId: "c1",
    projectId: "p1",
    name: "阿澈",
    kind: "direct" as const,
    headSeq: HEAD,
    lastPreview: "有什么可以帮你",
    unread,
    activeThreads: 0,
  };
}

const snapshot = {
  channel,
  members: [{ agentId: "a1", name: "阿澈", role: "前端", hue: 10, joinedSeq: 0 }],
  threads: [],
  cards: [],
  events: [
    { seq: 1, channelId: "c1", type: "message.posted", at: "2026-01-01T00:00:00.000Z", actor: { kind: "user" }, payload: { messageId: "m1", text: "在吗" } },
    { seq: 2, channelId: "c1", type: "message.posted", at: "2026-01-01T00:00:01.000Z", actor: { kind: "agent", agentId: "a1" }, payload: { messageId: "m2", text: "在的" } },
    { seq: 3, channelId: "c1", type: "message.posted", at: "2026-01-01T00:00:02.000Z", actor: { kind: "agent", agentId: "a1" }, payload: { messageId: "m3", text: "有什么可以帮你" } },
  ],
  headSeq: HEAD,
  live: [],
  readSeq: 0,
};







const server = vi.hoisted(() => ({ readSeq: 0, markRead: vi.fn() }));

vi.mock("../../../../adapters/transport/flow", () => ({
  flowApi: {
    listChannels: vi.fn(async () => [summary(server.readSeq >= HEAD ? 0 : 1)]),
    snapshot: vi.fn(async () => snapshot),
    welcomeDirect: vi.fn(async () => ({ ok: true })),
    history: vi.fn(async () => ({ events: [], hasMore: false })),
    directory: vi.fn(async () => []),
    markRead: server.markRead,
    thread: vi.fn(async () => ({})),
    controlThread: vi.fn(async () => ({})),
    cardAction: vi.fn(async () => ({})),
    patchChannel: vi.fn(async () => channel),
    deleteChannel: vi.fn(async () => ({ ok: true })),
    olderPeerReceipts: vi.fn(async () => ({ rows: [], next: null })),
  },
  subscribeFlowChannel: () => () => {},
  subscribeFlowSummaries: () => () => {},
}));

import FlowPage from "../FlowPage";
import { WorkbenchFlowDirectory } from "../WorkbenchFlowDirectory";

function Sidebar() {
  const active = useFlowStore((state) => state.activeChannelId);
  return <WorkbenchFlowDirectory defaultProjectId="p1" activeChannelId={active} />;
}

beforeEach(() => {
  useFlowStore.getState().reset();
  server.readSeq = 0;
  server.markRead.mockReset();
  server.markRead.mockImplementation(async (_channelId: string, seq: number) => {
    server.readSeq = seq;
    return { readSeq: seq };
  });
});

describe("flow read position", () => {
  it("clears the unread count of a channel opened with unread messages", async () => {
    render(
      <MemoryRouter initialEntries={["/flow?channel=c1"]}>
        <Sidebar />
        <FlowPage />
      </MemoryRouter>,
    );

    await waitFor(() => expect(server.markRead).toHaveBeenCalledWith("c1", HEAD), { timeout: 4000 });
    
    await waitFor(() => expect(useFlowStore.getState().summaries.c1?.unread).toBe(0));
    expect(useFlowStore.getState().channels.c1?.readSeq).toBe(HEAD);
  });

  it("keeps showing unread for a channel the user has not opened", async () => {
    useFlowStore.getState().setSummaries([summary(1)]);
    render(
      <MemoryRouter initialEntries={["/flow"]}>
        <Sidebar />
      </MemoryRouter>,
    );
    const row = await screen.findByRole("button", { name: /阿澈/ });
    expect(useFlowStore.getState().summaries.c1?.unread).toBe(1);
    expect(row.textContent).toContain("1");
  });
});

it("stops a thread immediately and preserves a newer run when stop fails", async () => {
  let rejectStop: (error: Error) => void = () => {};
  vi.mocked(flowApi.controlThread).mockReturnValueOnce(new Promise((_, reject) => { rejectStop = reject; }));
  render(<MemoryRouter initialEntries={["/flow?channel=c1"]}><FlowPage /></MemoryRouter>);
  await waitFor(() => expect(useFlowStore.getState().channels.c1).toBeDefined());
  const running: FlowThread = {
    id: "stop-thread", channelId: "c1", projectId: "p1", ownerAgentId: "a1", rootSessionId: "session-1",
    title: "Stop this work", brief: "", status: "running", revision: 1, createdAt: "", updatedAt: "",
  };
  act(() => {
    useFlowStore.getState().updateChannel("c1", (state) => ({ ...state, threads: { ...state.threads, [running.id]: running } }));
    useFlowStore.getState().setDrawer({ open: true, threadId: running.id, tab: "threads" });
  });
  fireEvent.click(await screen.findByRole("button", { name: /^(停止|Stop)$/ }));
  expect(useFlowStore.getState().channels.c1.threads[running.id].status).toBe("stopped");
  expect(screen.queryByRole("alertdialog")).toBeNull();
  const nextRun: FlowThread = { ...running, revision: 2 };
  act(() => useFlowStore.getState().updateChannel("c1", (state) => ({ ...state, threads: { ...state.threads, [running.id]: nextRun } })));
  await act(async () => rejectStop(new Error("Old stop failed")));
  expect(useFlowStore.getState().channels.c1.threads[running.id]).toBe(nextRun);
});
