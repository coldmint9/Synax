import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  agentRuntimeApi as api,
  type WorkspaceGitChanges,
  type WorkspaceRepositoryGit,
} from "../../../adapters/transport/agentRuntime";
import { useApiConnectivityStore } from "../../../shared/lib/apiConnectivity";
import {
  getWorkspaceGitSnapshot,
  invalidateWorkspaceGit,
  loadWorkspaceGit,
  resetSessionWorkspaceGit,
  useWorkspaceGit,
} from "../workspaceGitStore";

const runtime = vi.hoisted(() => ({
  active: true,
  handlers: new Set<{
    events: Record<string, (event: MessageEvent) => void>;
    onConnect?: () => void;
  }>(),
}));

vi.mock("../../../app/layouts/CachedWorkbenchPage", () => ({
  useWorkbenchPageActive: () => runtime.active,
}));
vi.mock("../../../adapters/transport/runtimeEventBus", () => ({
  subscribe: (subscription: Parameters<typeof runtime.handlers.add>[0]) => {
    runtime.handlers.add(subscription);
    return () => runtime.handlers.delete(subscription);
  },
}));

function repository(
  overrides: Partial<WorkspaceRepositoryGit> = {},
): WorkspaceRepositoryGit {
  return {
    rootId: "root",
    name: "Project",
    role: "primary",
    status: "ready",
    workspacePath: "/ws",
    branch: "main",
    headCommitSha: "abc",
    dirty: false,
    additions: 0,
    deletions: 0,
    changedFiles: [],
    revision: "rev-1",
    ...overrides,
  };
}

const changes = (
  repositories: WorkspaceRepositoryGit[],
  revision = "workspace-1",
): WorkspaceGitChanges => ({
  projectId: "project",
  revision,
  unchanged: false,
  repositories,
  refreshedAt: "now",
});

const emit = (type: string, payload: Record<string, unknown>) => {
  act(() => {
    for (const subscriber of runtime.handlers)
      subscriber.events[type]?.(new MessageEvent("message", { data: JSON.stringify(payload) }));
  });
};
const advance = async (ms = 0) => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
};

beforeEach(() => {
  vi.useFakeTimers();
  runtime.active = true;
  runtime.handlers.clear();
  invalidateWorkspaceGit();
  vi.spyOn(document, "hidden", "get").mockReturnValue(false);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it("loads one workspace snapshot and reuses it for every reader", async () => {
  const getChanges = vi
    .spyOn(api, "getWorkspaceGitChanges")
    .mockResolvedValue(changes([repository()]));

  await loadWorkspaceGit("project");
  await loadWorkspaceGit("project", { maxAgeMs: 120_000 });
  expect(getChanges).toHaveBeenCalledTimes(1);
  expect(getWorkspaceGitSnapshot("project")?.revision).toBe("workspace-1");
});

it("keeps session worktree snapshots and concurrent requests separate from the default checkout", async () => {
  const getChanges = vi.spyOn(api, "getWorkspaceGitChanges").mockImplementation(async (_projectId, options) =>
    changes([repository({
      workspacePath: options?.sessionId ? "/isolated" : "/ws",
      dirty: !options?.sessionId,
      unpushedCommitCount: options?.sessionId ? 1 : 0,
    })], options?.sessionId ?? "default"),
  );
  await Promise.all([
    loadWorkspaceGit("project-isolated", { force: true }),
    loadWorkspaceGit("project-isolated", { force: true, sessionId: "isolated" }),
  ]);
  expect(getChanges).toHaveBeenCalledTimes(2);
  expect(getWorkspaceGitSnapshot("project-isolated")?.repositories[0].dirty).toBe(true);
  expect(getWorkspaceGitSnapshot("project-isolated", "isolated")?.repositories[0]).toMatchObject({
    workspacePath: "/isolated", dirty: false, unpushedCommitCount: 1,
  });
  await loadWorkspaceGit("project-isolated", { sessionId: "isolated", maxAgeMs: 120_000 });
  expect(getChanges).toHaveBeenCalledTimes(2);
});

it("sends the held revision and keeps object identity when the server answers unchanged", async () => {
  const getChanges = vi.spyOn(api, "getWorkspaceGitChanges");
  getChanges.mockResolvedValueOnce(changes([repository()]));
  await loadWorkspaceGit("project");
  const first = getWorkspaceGitSnapshot("project")!;

  getChanges.mockResolvedValueOnce({
    projectId: "project",
    revision: "workspace-1",
    unchanged: true,
    repositories: [],
    refreshedAt: "later",
  });
  invalidateWorkspaceGit("project");
  const next = await loadWorkspaceGit("project");

  expect(getChanges).toHaveBeenLastCalledWith("project", {
    sessionId: undefined,
    revision: "workspace-1",
  });
  expect(next).toBe(first);
  expect(next?.repositories).toBe(first.repositories);
});

it("never keeps a conversation snapshot that claims a revision without its facts", async () => {
  const getChanges = vi.spyOn(api, "getWorkspaceGitChanges");
  getChanges.mockResolvedValueOnce(changes([repository({ dirty: true })]));
  await loadWorkspaceGit("project-borrow");
  expect(getWorkspaceGitSnapshot("project-borrow")?.repositories).toHaveLength(1);

  
  getChanges.mockResolvedValueOnce({
    projectId: "project-borrow",
    revision: "workspace-1",
    unchanged: true,
    repositories: [],
    refreshedAt: "later",
  });
  await loadWorkspaceGit("project-borrow", { force: true, sessionId: "borrow" });

  expect(getChanges).toHaveBeenLastCalledWith("project-borrow", {
    sessionId: "borrow",
    revision: "workspace-1",
  });
  expect(getWorkspaceGitSnapshot("project-borrow", "borrow")?.repositories).toHaveLength(1);
});

it("only replaces the repositories whose revision changed", async () => {
  const getChanges = vi.spyOn(api, "getWorkspaceGitChanges");
  const primary = repository();
  const reference = repository({ rootId: "ref", name: "Docs", role: "reference", revision: "ref-1" });
  getChanges.mockResolvedValueOnce(changes([primary, reference]));
  await loadWorkspaceGit("project");
  const first = getWorkspaceGitSnapshot("project")!;

  const nextReference = { ...reference, revision: "ref-2", dirty: true, changedFiles: [{ path: "a.md", status: "modified", additions: 1, deletions: 0, staged: false, untracked: false }] };
  getChanges.mockResolvedValueOnce(changes([{ ...primary }, nextReference], "workspace-2"));
  invalidateWorkspaceGit("project");
  const next = await loadWorkspaceGit("project");

  expect(next!.repositories[0]).toBe(first.repositories[0]);
  expect(next!.repositories[1]).toBe(nextReference);
});

it("revalidates for events of its own workspace only", async () => {
  const getChanges = vi
    .spyOn(api, "getWorkspaceGitChanges")
    .mockResolvedValue(changes([repository()]));
  renderHook(() => useWorkspaceGit("project"));
  await advance();
  expect(getChanges).toHaveBeenCalledTimes(1);

  emit("session_step_completed", { sessionId: "other", projectId: "another-project" });
  await advance(1_000);
  expect(getChanges).toHaveBeenCalledTimes(1);

  emit("session_step_completed", { sessionId: "s", projectId: "project" });
  await advance(300);
  expect(getChanges).toHaveBeenCalledTimes(2);
});

it("keeps polling slowly while nothing publishes events", async () => {
  const getChanges = vi
    .spyOn(api, "getWorkspaceGitChanges")
    .mockResolvedValue(changes([repository()]));
  renderHook(() => useWorkspaceGit("project"));
  await advance();
  expect(getChanges).toHaveBeenCalledTimes(1);

  await advance(119_000);
  expect(getChanges).toHaveBeenCalledTimes(1);
  await advance(2_000);
  expect(getChanges).toHaveBeenCalledTimes(2);
});

it("does not poll while hidden or while the workbench page is inactive", async () => {
  const getChanges = vi
    .spyOn(api, "getWorkspaceGitChanges")
    .mockResolvedValue(changes([repository()]));
  vi.spyOn(document, "hidden", "get").mockReturnValue(true);
  const hidden = renderHook(() => useWorkspaceGit("project"));
  await advance(120_000);
  expect(getChanges).not.toHaveBeenCalled();

  vi.spyOn(document, "hidden", "get").mockReturnValue(false);
  runtime.active = false;
  hidden.rerender();
  invalidateWorkspaceGit("project");
  await advance(120_000);
  expect(getChanges).not.toHaveBeenCalled();

  runtime.active = true;
  hidden.rerender();
  await advance();
  expect(getChanges).toHaveBeenCalledTimes(1);
});

it("discards a pre-switch request and does not retain a different checkout with identical Git facts", async () => {
  let resolveOld!: (value: WorkspaceGitChanges) => void;
  const old = new Promise<WorkspaceGitChanges>(resolve => { resolveOld = resolve; });
  const get = vi.spyOn(api, "getWorkspaceGitChanges").mockReturnValueOnce(old)
    .mockResolvedValueOnce(changes([repository({ workspacePath: "/new-tree" })], "new-scope"));
  const pending = loadWorkspaceGit("switch-project", { sessionId: "switch-session" });
  resetSessionWorkspaceGit("switch-project", "switch-session");
  await loadWorkspaceGit("switch-project", { sessionId: "switch-session" });
  resolveOld(changes([repository({ workspacePath: "/old-tree" })]));
  await pending;
  expect(getWorkspaceGitSnapshot("switch-project", "switch-session")?.repositories[0].workspacePath).toBe("/new-tree");
  get.mockResolvedValueOnce(changes([repository({ workspacePath: "/another-tree" })], "another-scope"));
  await loadWorkspaceGit("switch-project", { sessionId: "switch-session" });
  expect(getWorkspaceGitSnapshot("switch-project", "switch-session")?.repositories[0].workspacePath).toBe("/another-tree");
});

it("shows the workspace snapshot to a conversation that has never loaded it", async () => {
  const getChanges = vi
    .spyOn(api, "getWorkspaceGitChanges")
    .mockResolvedValue(changes([repository()]));
  await loadWorkspaceGit("shared-project");
  expect(getWorkspaceGitSnapshot("shared-project", "session-b")?.revision).toBe(
    "workspace-1",
  );
  expect(getChanges).toHaveBeenCalledTimes(1);
});

it("retries a failed cold-start read long before the slow window", async () => {
  const getChanges = vi.spyOn(api, "getWorkspaceGitChanges");
  getChanges.mockRejectedValueOnce(new Error("runtime is not up yet"));
  getChanges.mockResolvedValue(changes([repository()]));

  renderHook(() => useWorkspaceGit("project-cold-start"));
  await advance();
  expect(getChanges).toHaveBeenCalledTimes(1);
  expect(getWorkspaceGitSnapshot("project-cold-start")).toBeNull();

  await advance(1_100);
  expect(getChanges).toHaveBeenCalledTimes(2);
  expect(getWorkspaceGitSnapshot("project-cold-start")?.repositories[0].branch).toBe(
    "main",
  );
});

it("revalidates once the local API comes back", async () => {
  const getChanges = vi
    .spyOn(api, "getWorkspaceGitChanges")
    .mockRejectedValue(new Error("offline"));
  renderHook(() => useWorkspaceGit("project-recovery"));
  await advance();
  
  await advance(10_000);
  const before = getChanges.mock.calls.length;

  getChanges.mockResolvedValue(changes([repository()]));
  act(() => {
    useApiConnectivityStore.getState().markFailure(true);
    useApiConnectivityStore.getState().markSuccess();
  });
  await advance(300);

  expect(getChanges.mock.calls.length).toBe(before + 1);
  expect(getWorkspaceGitSnapshot("project-recovery")?.repositories[0].branch).toBe(
    "main",
  );
});

it("shares one retry chain per workspace binding, not one per reader", async () => {
  const getChanges = vi
    .spyOn(api, "getWorkspaceGitChanges")
    .mockRejectedValue(new Error("offline"));
  renderHook(() => useWorkspaceGit("project-shared-retry"));
  renderHook(() => useWorkspaceGit("project-shared-retry"));
  await advance();
  expect(getChanges).toHaveBeenCalledTimes(1);

  await advance(1_100);
  expect(getChanges).toHaveBeenCalledTimes(2);
});
