import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook, waitFor } from "@testing-library/react";
import { agentRuntimeApi, type SessionBadgeRow } from "../../adapters/transport/agentRuntime";
import {
  isSessionUnread,
} from "./state/agentSessionStore";
import {
  projectSessionActivity,
  projectSessionBadge,
  useProjectSessionBadges,
} from "./projectSessionBadges";
import {
  sessionStatusDot,
  type SessionStatusTone,
} from "./sessionStatusDot";

const markerState = vi.hoisted(() => ({
  active: { projectId: "current", readSessionMarkers: {} as Record<string, string> },
  saved: {} as Record<string, Record<string, string>>,
}));


const busState = vi.hoisted(() => ({
  events: {} as Record<string, (event: MessageEvent) => void>,
}));

const memberState = vi.hoisted(() => ({ ids: new Set<string>() }));
vi.mock("./useFlowMemberSessions", () => ({
  useChannelMemberIds: () => memberState.ids,
}));
vi.mock("./state/agentSessionStore", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./state/agentSessionStore")>();
  return {
    ...actual,
    useAgentSessionStore: (selector: (state: typeof markerState.active) => unknown) => selector(markerState.active),
    loadReadMarkers: (projectId: string) => markerState.saved[projectId] ?? {},
  };
});
vi.mock("../../adapters/transport/runtimeEventBus", () => ({
  subscribe: (sub: { events?: Record<string, (event: MessageEvent) => void> }) => {
    busState.events = sub.events ?? {};
    return () => {
      busState.events = {};
    };
  },
}));

const now = Date.parse("2026-10-23T10:00:00Z");

const updatedAt = new Date(now - 1000).toISOString();
const older = new Date(now - 5000).toISOString();
const row = (
  id: string,
  status: SessionBadgeRow["status"],
  overrides: Partial<SessionBadgeRow> = {},
): SessionBadgeRow => ({ id, status, projectId: "workspace", updatedAt, ...overrides });

const COUNTER_BY_TONE: Record<SessionStatusTone, keyof ReturnType<typeof projectSessionBadge>> = {
  warning: "waitingInput",
  danger: "unreadFailed",
  running: "running",
  success: "unreadCompleted",
};

describe("workspace session activity", () => {
  beforeEach(() => {
    markerState.active = { projectId: "current", readSessionMarkers: {} };
    markerState.saved = {};
    busState.events = {};
    memberState.ids = new Set();
    vi.spyOn(Date, "now").mockReturnValue(now);
  });
  afterEach(() => vi.restoreAllMocks());

  it("counts exactly the dots its rows paint, in the same tone", () => {
    const statuses: SessionBadgeRow["status"][] = [
      "stopping",
      "queued",
      "running",
      "waiting_permission",
      "waiting_input",
      "paused",
      "interrupted",
      "completed",
      "failed",
      "cancelled",
    ];
    for (const status of statuses) {
      for (const readMarkers of [{}, { s: updatedAt }, { s: older }]) {
        const session = row("s", status);
        const tone = sessionStatusDot({
          status,
          unread: isSessionUnread(session, readMarkers),
        });
        const badge = projectSessionBadge({ sessions: [session], readMarkers });
        expect([status, readMarkers, badge.total]).toEqual([
          status,
          readMarkers,
          tone ? 1 : 0,
        ]);
        for (const [toneName, counter] of Object.entries(COUNTER_BY_TONE)) {
          expect([status, readMarkers, badge[counter]]).toEqual([
            status,
            readMarkers,
            toneName === tone ? 1 : 0,
          ]);
        }
      }
    }
  });

  it("never counts a conversation its branch cannot show", () => {
    const badge = projectSessionBadge({
      sessions: [row("live", "running"), row("member", "running")],
      readMarkers: {},
      excludeSessionIds: new Set(["member"]),
    });
    expect(badge).toEqual({
      waitingInput: 0,
      unreadFailed: 0,
      running: 1,
      unreadCompleted: 0,
      total: 1,
    });
  });

  it("drops a running channel member from the workspace chip", async () => {
    vi.spyOn(agentRuntimeApi, "listSessionBadges").mockResolvedValue({
      items: [row("live", "running"), row("member", "running")],
    });
    memberState.ids = new Set(["member"]);
    const view = renderHook(() => useProjectSessionBadges(["workspace"]));
    await waitFor(() => expect(view.result.current.badges.workspace.running).toBe(1));

    
    memberState.ids = new Set();
    view.rerender();
    expect(view.result.current.badges.workspace.running).toBe(2);
    view.unmount();
  });

  it("reports no chip dot for a finished result the list has nothing to show", () => {
    const badge = projectSessionBadge({
      sessions: [row("done", "completed"), row("failed", "failed")],
      readMarkers: {},
    });
    expect(badge).toEqual({
      waitingInput: 0,
      unreadFailed: 0,
      running: 0,
      unreadCompleted: 0,
      total: 0,
    });
  });

  it("counts a finished result only while its read marker predates the row", () => {
    const badge = projectSessionBadge({
      sessions: [row("done", "completed"), row("failed", "failed")],
      readMarkers: { done: updatedAt, failed: older },
    });
    expect(badge).toEqual({
      waitingInput: 0,
      unreadFailed: 1,
      running: 0,
      unreadCompleted: 0,
      total: 1,
    });
  });

  it("keeps resting work and prompts counted whatever the read state", () => {
    const badge = projectSessionBadge({
      sessions: [
        row("input", "waiting_input"),
        row("approval", "waiting_permission"),
        row("paused", "paused"),
        row("interrupted", "interrupted"),
        row("queued", "queued"),
        row("stopping", "stopping"),
      ],
      readMarkers: { input: updatedAt, approval: updatedAt, paused: updatedAt },
    });
    expect(badge).toEqual({
      waitingInput: 4,
      unreadFailed: 0,
      running: 2,
      unreadCompleted: 0,
      total: 6,
    });
  });

  it("summarises every workspace against its own markers", async () => {
    markerState.active = { projectId: "current", readSessionMarkers: {} };
    markerState.saved = { other: { done: older } };
    vi.spyOn(agentRuntimeApi, "listSessionBadges").mockResolvedValue({
      items: [
        row("done", "completed", { projectId: "other" }),
        row("live", "running", { projectId: "current" }),
      ],
    });
    const view = renderHook(() => useProjectSessionBadges(["current", "other"]));
    await waitFor(() => expect(view.result.current.badges.other.unreadCompleted).toBe(1));
    expect(view.result.current.badges.current.running).toBe(1);

    
    markerState.active = { projectId: "other", readSessionMarkers: { done: updatedAt } };
    view.rerender();
    expect(view.result.current.badges.other.total).toBe(0);
    expect(view.result.current.badges.current.running).toBe(1);
    view.unmount();
  });

  it("pushes a session left running in another workspace and follows it to completion", async () => {
    markerState.saved = { workspace: { live: older } };
    const doneAt = new Date(now).toISOString();
    const request = vi.spyOn(agentRuntimeApi, "listSessionBadges").mockResolvedValue({
      items: [row("live", "running")],
    });
    const view = renderHook(() => useProjectSessionBadges(["current", "workspace"]));
    await waitFor(() => expect(view.result.current.badges.workspace.running).toBe(1));

    request.mockResolvedValue({ items: [{ ...row("live", "completed"), updatedAt: doneAt }] });
    act(() => {
      busState.events.session_changed?.({
        data: JSON.stringify({ sessionId: "live", patch: { status: "completed", updatedAt: doneAt } }),
      } as MessageEvent);
    });
    await waitFor(
      () => expect(view.result.current.badges.workspace.unreadCompleted).toBe(1),
      { timeout: 3000 },
    );
    expect(view.result.current.badges.workspace.running).toBe(0);
    view.unmount();
  });

  it.each([
    [1, 2, 3, 4, "waiting", 1],
    [0, 2, 3, 4, "failed", 2],
    [0, 0, 3, 4, "running", 3],
    [0, 0, 0, 4, "unread", 4],
  ] as const)("prioritizes counts %s/%s/%s/%s as %s", (waitingInput, unreadFailed, running, unreadCompleted, status, count) => {
    expect(projectSessionActivity({ waitingInput, unreadFailed, running, unreadCompleted, total: waitingInput + unreadFailed + running + unreadCompleted }))
      .toEqual({ status, count });
  });

  it("hides an empty or unavailable activity summary", () => {
    expect(projectSessionActivity()).toBeUndefined();
    expect(projectSessionActivity({ waitingInput: 0, unreadFailed: 0, running: 0, unreadCompleted: 0, total: 0 })).toBeUndefined();
  });
});
