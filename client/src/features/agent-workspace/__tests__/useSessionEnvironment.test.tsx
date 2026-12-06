import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  agentRuntimeApi as api,
  type SessionEnvironmentOutputs,
  type SessionEnvironmentRoots,
} from "../../../adapters/transport/agentRuntime";
import {
  invalidateSessionEnvironmentCards,
  loadSessionEnvironmentOutputs,
  useSessionEnvironmentOutputs,
  useSessionEnvironmentRoots,
} from "../useSessionEnvironment";
import { useAgentSessionStore } from "../state/agentSessionStore";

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

const roots = (sessionId: string) =>
  ({
    sessionId,
    projectId: "project",
    workspacePath: "/ws",
    repositories: [],
    refreshedAt: "first",
  }) as SessionEnvironmentRoots;

const outputs = (sessionId: string) =>
  ({
    sessionId,
    projectId: "project",
    checkoutRootId: "project",
    byRoot: {},
    editedPathsByRoot: {},
    refreshedAt: "first",
  }) as SessionEnvironmentOutputs;

const emit = (
  type: string,
  payload: { sessionId?: string; projectId?: string; patch?: Record<string, unknown> },
) => {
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
  invalidateSessionEnvironmentCards();
  useAgentSessionStore.setState({ selectedSessionId: null, detailLoading: false });
  vi.spyOn(document, "hidden", "get").mockReturnValue(false);
});

it("waits for the initial transcript before scanning archived output records", async () => {
  const getOutputs = vi.spyOn(api, "getSessionEnvironmentOutputs").mockResolvedValue(outputs("s"));
  const getRoots = vi.spyOn(api, "getSessionEnvironmentRoots").mockResolvedValue(roots("s"));
  useAgentSessionStore.setState({ selectedSessionId: "s", detailLoading: true });
  renderHook(() => { useSessionEnvironmentOutputs("s"); useSessionEnvironmentRoots("s"); });
  await advance();
  expect(getRoots).toHaveBeenCalledTimes(1);
  expect(getOutputs).not.toHaveBeenCalled();
  act(() => useAgentSessionStore.setState({ detailLoading: false }));
  await advance();
  expect(getOutputs).toHaveBeenCalledTimes(1);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  invalidateSessionEnvironmentCards();
  vi.restoreAllMocks();
});

it("shares one request per card and reuses it when the session comes back", async () => {
  const getRoots = vi.spyOn(api, "getSessionEnvironmentRoots").mockResolvedValue(roots("a"));
  const first = renderHook(({ id }) => useSessionEnvironmentRoots(id), {
    initialProps: { id: "a" as string | null },
  });
  const second = renderHook(() => useSessionEnvironmentRoots("a"));
  await advance();
  expect(getRoots).toHaveBeenCalledTimes(1);
  expect(first.result.current.value?.sessionId).toBe("a");
  expect(second.result.current.value?.sessionId).toBe("a");

  first.rerender({ id: "b" });
  await advance();
  expect(getRoots).toHaveBeenCalledTimes(2);

  
  first.rerender({ id: "a" });
  await advance();
  expect(first.result.current.value?.sessionId).toBe("a");
  expect(getRoots).toHaveBeenCalledTimes(2);
});

it("keeps output readers quiet on a timestamp-only refresh and returns the latest check time", async () => {
  const first = outputs("s");
  const fetch = vi.spyOn(api, "getSessionEnvironmentOutputs").mockResolvedValue(first);
  const hook = renderHook(() => useSessionEnvironmentOutputs("s"));
  await advance();
  const original = hook.result.current.value;
  fetch.mockResolvedValue({ ...first, refreshedAt: "later" });
  await advance(60_000);
  expect(hook.result.current.value).toBe(original);
  expect((await loadSessionEnvironmentOutputs("s", 10_000))?.refreshedAt).toBe("later");

  fetch.mockResolvedValue({ ...first, byRoot: { project: ["report.txt"] } });
  await advance(60_000);
  expect(hook.result.current.value?.byRoot.project).toEqual(["report.txt"]);
});

it("keeps cards independent: one card's event does not reload another", async () => {
  const getRoots = vi.spyOn(api, "getSessionEnvironmentRoots").mockResolvedValue(roots("s"));
  const getOutputs = vi.spyOn(api, "getSessionEnvironmentOutputs").mockResolvedValue(outputs("s"));
  renderHook(() => useSessionEnvironmentRoots("s"));
  renderHook(() => useSessionEnvironmentOutputs("s"));
  await advance();
  expect(getRoots).toHaveBeenCalledTimes(1);
  expect(getOutputs).toHaveBeenCalledTimes(1);

  
  emit("session_step_completed", { sessionId: "s", projectId: "project" });
  await advance(300);
  expect(getOutputs).toHaveBeenCalledTimes(2);
  expect(getRoots).toHaveBeenCalledTimes(1);

  
  emit("session_changed", { sessionId: "s", patch: { title: "rename" } });
  await advance(300);
  expect(getRoots).toHaveBeenCalledTimes(1);
  emit("session_changed", {
    sessionId: "s",
    patch: { sessionMetadata: { backend: { workDir: "/other" } } },
  });
  await advance(300);
  expect(getRoots).toHaveBeenCalledTimes(2);
});

it("ignores events for other sessions and batches bursts", async () => {
  const getOutputs = vi.spyOn(api, "getSessionEnvironmentOutputs").mockResolvedValue(outputs("s"));
  renderHook(() => useSessionEnvironmentOutputs("s"));
  await advance();
  expect(getOutputs).toHaveBeenCalledTimes(1);

  emit("session_step_completed", { sessionId: "other", projectId: "project" });
  await advance(1_000);
  expect(getOutputs).toHaveBeenCalledTimes(1);

  for (let index = 0; index < 5; index += 1)
    emit("session_step_completed", { sessionId: "s", projectId: "project" });
  await advance(300);
  expect(getOutputs).toHaveBeenCalledTimes(2);
});

it("stops polling while the workbench page is inactive", async () => {
  const getOutputs = vi.spyOn(api, "getSessionEnvironmentOutputs").mockResolvedValue(outputs("s"));
  runtime.active = false;
  const hook = renderHook(() => useSessionEnvironmentOutputs("s"));
  await advance(120_000);
  expect(getOutputs).not.toHaveBeenCalled();
  expect(hook.result.current.loading).toBe(false);

  runtime.active = true;
  hook.rerender();
  await advance();
  expect(getOutputs).toHaveBeenCalledTimes(1);
});

it("does not poll while the document is hidden, and resumes on visibility", async () => {
  const getOutputs = vi.spyOn(api, "getSessionEnvironmentOutputs").mockResolvedValue(outputs("s"));
  vi.spyOn(document, "hidden", "get").mockReturnValue(true);
  renderHook(() => useSessionEnvironmentOutputs("s"));
  await advance(5_000);
  expect(getOutputs).not.toHaveBeenCalled();

  vi.spyOn(document, "hidden", "get").mockReturnValue(false);
  act(() => {
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await advance();
  expect(getOutputs).toHaveBeenCalledTimes(1);
});
