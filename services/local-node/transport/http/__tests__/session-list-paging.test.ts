import { afterEach, describe, expect, it, vi } from "vitest";
import { agentRuntimeRoutes } from "../agent-runtime/index.js";
import { runtimeFacade } from "../../../modules/agent-runtime/sidecar/runtime-facade.js";


const row = (id: string, updatedAt: string, pinned = false) => ({
  id,
  projectId: "p1",
  parentSessionId: null,
  childSessionIds: [],
  nodeId: null,
  profileId: "planner",
  status: "completed",
  title: id,
  prompt: id,
  contextSnapshotId: null,
  thinkingMode: "standard",
  permissionRules: [],
  skillIds: [],
  mcpServerIds: [],
  createdAt: updatedAt,
  updatedAt,
  completedAt: null,
  resultSummary: null,
  blockedReason: null,
  activeRunId: null,
  pendingResumeToken: null,
  sessionMetadata: pinned ? { pinned: true } : {},
});

const listSessions = async (query: string) =>
  (await agentRuntimeRoutes.request(`http://localhost/sessions?${query}`)).json();

afterEach(() => vi.restoreAllMocks());

describe("session list paging order", () => {
  it("serves pinned rows on the first page even when they are the oldest", async () => {
    vi.spyOn(runtimeFacade, "listSessionProjection").mockResolvedValue([
      row("newest", "2026-10-30T10:00:00.000Z"),
      row("second", "2026-10-30T09:00:00.000Z"),
      row("third", "2026-10-30T08:00:00.000Z"),
      
      row("old-pinned", "2026-01-01T00:00:00.000Z", true),
    ] as never);

    const first = await listSessions("projectId=p1&limit=2&offset=0");
    expect(first.items.map((item: { id: string }) => item.id)).toEqual([
      "old-pinned",
      "newest",
    ]);
    expect(first.items[0].sessionMetadata.pinned).toBe(true);
    expect(first.totalCount).toBe(4);

    const second = await listSessions("projectId=p1&limit=2&offset=2");
    expect(second.items.map((item: { id: string }) => item.id)).toEqual([
      "second",
      "third",
    ]);
  });

  it("serves a history row on the first page once the user writes again", async () => {
    vi.spyOn(runtimeFacade, "listSessionProjection").mockResolvedValue([
      row("fresh", "2026-10-30T10:00:00.000Z"),
      row("history", "2026-01-01T00:00:00.000Z"),
    ] as never);

    const beforeWrite = await listSessions("projectId=p1&limit=1&offset=0");
    expect(beforeWrite.items.map((item: { id: string }) => item.id)).toEqual([
      "fresh",
    ]);

    
    vi.restoreAllMocks();
    vi.spyOn(runtimeFacade, "listSessionProjection").mockResolvedValue([
      row("fresh", "2026-10-30T10:00:00.000Z"),
      {
        ...row("history", "2026-01-01T00:00:00.000Z"),
        updatedAt: "2026-11-02T00:00:00.000Z",
        lastUserMessageAt: "2026-11-02T00:00:00.000Z",
      },
    ] as never);

    const first = await listSessions("projectId=p1&limit=1&offset=0");
    expect(first.items.map((item: { id: string }) => item.id)).toEqual([
      "history",
    ]);
    const secondPage = await listSessions("projectId=p1&limit=1&offset=1");
    expect(secondPage.items.map((item: { id: string }) => item.id)).toEqual([
      "fresh",
    ]);
  });

  it("keeps a row on its page when a run bumps its updatedAt", async () => {
    vi.spyOn(runtimeFacade, "listSessionProjection").mockResolvedValue([
      row("newest", "2026-10-30T10:00:00.000Z"),
      row("older", "2026-10-20T10:00:00.000Z"),
    ] as never);

    const first = await listSessions("projectId=p1&limit=1&offset=0");
    expect(first.items.map((item: { id: string }) => item.id)).toEqual([
      "newest",
    ]);

    
    vi.restoreAllMocks();
    vi.spyOn(runtimeFacade, "listSessionProjection").mockResolvedValue([
      row("newest", "2026-10-30T10:00:00.000Z"),
      { ...row("older", "2026-10-20T10:00:00.000Z"), updatedAt: "2026-11-02T00:00:00.000Z" },
    ] as never);

    const again = await listSessions("projectId=p1&limit=1&offset=0");
    expect(again.items.map((item: { id: string }) => item.id)).toEqual([
      "newest",
    ]);
    const secondPage = await listSessions("projectId=p1&limit=1&offset=1");
    expect(secondPage.items.map((item: { id: string }) => item.id)).toEqual([
      "older",
    ]);
  });

  it("filters pinned rows across workspaces, which is how the rail seats them", async () => {
    vi.spyOn(runtimeFacade, "listSessionProjection").mockResolvedValue([
      row("recent", "2026-11-02T00:00:00.000Z"),
      row("kept-a", "2026-01-01T00:00:00.000Z", true),
      {
        ...row("kept-b", "2026-02-01T00:00:00.000Z", true),
        projectId: "p2",
      },
    ] as never);

    const pinned = await listSessions("pinned=true&limit=10");
    expect(pinned.items.map((item: { id: string }) => item.id)).toEqual([
      "kept-b",
      "kept-a",
    ]);
    expect(pinned.totalCount).toBe(2);

    const unpinned = await listSessions("pinned=false&limit=10");
    expect(unpinned.items.map((item: { id: string }) => item.id)).toEqual([
      "recent",
    ]);

    const all = await listSessions("limit=10");
    expect(all.items).toHaveLength(3);
  });

  it("filters flow member rows across workspaces, apart from the tasks they run", async () => {
    vi.spyOn(runtimeFacade, "listSessionProjection").mockResolvedValue([
      row("task", "2026-11-02T00:00:00.000Z"),
      { ...row("member-a", "2026-11-01T00:00:00.000Z"), sessionMetadata: { flow: { role: "member", channelId: "ch1" } } },
      { ...row("member-b", "2026-10-01T00:00:00.000Z"), projectId: "p2", sessionMetadata: { flow: { role: "member", channelId: "ch2" } } },
      { ...row("executor", "2026-11-03T00:00:00.000Z"), sessionMetadata: { flow: { role: "executor", channelId: "ch1" } } },
      
      { ...row("thread", "2026-11-04T00:00:00.000Z"), sessionMetadata: { flow: { channelId: "ch1", threadId: "t1" } } },
    ] as never);

    const members = await listSessions("flowRole=member&limit=10");
    expect(members.items.map((item: { id: string }) => item.id)).toEqual([
      "member-a",
      "member-b",
    ]);
    expect(members.totalCount).toBe(2);

    const all = await listSessions("limit=10");
    expect(all.items).toHaveLength(5);
  });
});
