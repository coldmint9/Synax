import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { agentRuntimeApi, type AgentRun, type AgentSession } from "../../../../adapters/transport/agentRuntime";
import { useAgentSessionStore } from "../agentSessionStore";
import { ConversationController } from "../conversationController";
import { conversationActions } from "../conversationActions";
import { usePendingSubmissionStore } from "../pendingSubmissionStore";

import { useShellStore } from "../../../../shared/state/shellStore";

const side = { id: "side", parentSessionId: "parent", projectId: "p", status: "completed", activeRunId: null,
  sessionMetadata: { subagentKind: "side-chat" } } as AgentSession;
let controller: ConversationController;
beforeEach(() => {
  controller = new ConversationController(side.id);
  controller.seedSession(side);
  vi.spyOn(controller, "refresh").mockResolvedValue();
  usePendingSubmissionStore.setState({ items: {} });
  useAgentSessionStore.setState({ ...useAgentSessionStore.getInitialState(), selectedSessionId: "parent", sessions: [] });
});
afterEach(() => { vi.restoreAllMocks(); usePendingSubmissionStore.setState({ items: {} }); });

it("sends an optimistic child turn without list insertion or parent selection changes", async () => {
  const run = { id: "side-run", sessionId: side.id, status: "queued" } as AgentRun;
  let resolve!: (value: { run: AgentRun; reused: boolean }) => void;
  const submit = vi.spyOn(agentRuntimeApi, "submitRun").mockReturnValue(new Promise(done => { resolve = done; }));
  const sending = conversationActions(controller).submitOrEnqueueSessionInput(side.id, { message: "Question about parent history" });
  expect(usePendingSubmissionStore.getState().items.side?.message.content).toBe("Question about parent history");
  resolve({ run, reused: false });
  expect(await sending).toBe("sent");
  expect(submit).toHaveBeenCalledWith(side.id, expect.objectContaining({ message: "Question about parent history" }), expect.any(String), "continue");
  expect(controller.getSnapshot().session).toMatchObject({ status: "running", activeRunId: run.id });
  expect(useAgentSessionStore.getState().selectedSessionId).toBe("parent");
  expect(useAgentSessionStore.getState().sessions).toEqual([]);
});

it("queues against the child while it runs without submitting a second simultaneous run", async () => {
  controller.acceptRun({ id: "run", sessionId: side.id, status: "running" } as AgentRun);
  const enqueue = vi.spyOn(agentRuntimeApi, "enqueueInput").mockResolvedValue({ items: [] });
  vi.spyOn(agentRuntimeApi, "listInputQueue").mockResolvedValue({ items: [] });
  const submit = vi.spyOn(agentRuntimeApi, "submitRun");
  expect(await conversationActions(controller).submitOrEnqueueSessionInput(side.id, { message: "Follow-up" })).toBe("queued");
  expect(enqueue).toHaveBeenCalledWith(side.id, { message: "Follow-up", requestId: expect.any(String) });
  expect(submit).not.toHaveBeenCalled();
});

it("shows guidance before admission and hands a finished run back to the queue", async () => {
  controller.acceptRun({ id: "active", sessionId: side.id, status: "running" } as AgentRun);
  const previous = useShellStore.getState().preferences;
  useShellStore.setState({ preferences: { ...previous, busySendStrategy: "steer" } });
  try {
    let finish!: (result: { items: []; projectionRevision: number }) => void;
    const enqueue = vi.spyOn(agentRuntimeApi, "enqueueInput").mockImplementation(
      () => new Promise(resolve => { finish = resolve; }),
    );
    const sending = conversationActions(controller).submitOrEnqueueSessionInput(side.id, { message: "change direction" });
    expect(enqueue).toHaveBeenCalledWith(side.id, expect.objectContaining({ steerRunId: "active" }));
    expect(usePendingSubmissionStore.getState().items.side?.message).toMatchObject({ content: "change direction", runId: "active" });
    finish({ items: [], projectionRevision: 2 });
    expect(await sending).toBe("queued");
    expect(usePendingSubmissionStore.getState().items.side).toBeUndefined();

    enqueue.mockResolvedValueOnce({ guided: true });
    expect(await conversationActions(controller).submitOrEnqueueSessionInput(side.id, { message: "next" })).toBe("sent");
    expect(usePendingSubmissionStore.getState().items.side?.message.content).toBe("next");
  } finally {
    useShellStore.setState({ preferences: previous });
  }
});

it("removes the optimistic child message on rejection and keeps the error retryable", async () => {
  vi.spyOn(agentRuntimeApi, "submitRun").mockRejectedValue(new Error("Not available"));
  await expect(conversationActions(controller).submitOrEnqueueSessionInput(side.id, { message: "Retry me" })).rejects.toThrow("Not available");
  expect(usePendingSubmissionStore.getState().items.side).toBeUndefined();
  expect(controller.getSnapshot().session).toBe(side);
});

it("cancels only the child run and reconciles its controller", async () => {
  controller.acceptRun({ id: "run", sessionId: side.id, status: "running" } as AgentRun);
  const cancel = vi.spyOn(agentRuntimeApi, "cancelSession").mockResolvedValue({ session: side } as never);
  await conversationActions(controller).cancelSessionRun(side.id);
  expect(cancel).toHaveBeenCalledWith(side.id, "run");
  expect(controller.refresh).toHaveBeenCalledOnce();
  await expect(conversationActions(controller).cancelSessionRun("parent")).rejects.toThrow("scope changed");
  expect(cancel).toHaveBeenCalledTimes(1);
});

it("ends the child immediately and permits a new turn before stop acknowledgement", async () => {
  controller.acceptRun({ id: "old-run", sessionId: side.id, status: "running" } as AgentRun);
  let finishStop!: () => void;
  vi.spyOn(agentRuntimeApi, "cancelSession").mockReturnValue(new Promise(resolve => {
    finishStop = () => resolve({ session: side } as never);
  }));
  const stopping = conversationActions(controller).cancelSessionRun(side.id);
  expect(controller.getSnapshot().session).toMatchObject({
    status: "interrupted", activeRunId: null, sessionMetadata: { manualStop: expect.any(Object) },
  });
  const run = { id: "new-run", sessionId: side.id, status: "running" } as AgentRun;
  vi.spyOn(agentRuntimeApi, "submitRun").mockResolvedValue({ run, reused: false });
  const sending = conversationActions(controller).submitOrEnqueueSessionInput(side.id, { message: "New instruction" });
  expect(controller.getSnapshot().session).toMatchObject({ status: "running", activeRunId: null });
  expect(usePendingSubmissionStore.getState().items.side?.message.content).toBe("New instruction");
  expect(agentRuntimeApi.submitRun).not.toHaveBeenCalled();
  finishStop(); await stopping;
  expect(await sending).toBe("sent");
  expect(controller.getSnapshot().session?.activeRunId).toBe("new-run");
});

it("keeps a newer child run when an old stop is rejected", async () => {
  controller.acceptRun({ id: "old-run", sessionId: side.id, status: "running" } as AgentRun);
  let failStop!: (error: Error) => void;
  vi.spyOn(agentRuntimeApi, "cancelSession").mockReturnValue(new Promise((_, reject) => { failStop = reject; }));
  const stopping = conversationActions(controller).cancelSessionRun(side.id);
  controller.acceptRun({ id: "new-run", sessionId: side.id, status: "running" } as AgentRun);
  failStop(new Error("Old stop rejected"));
  await expect(stopping).rejects.toThrow("Old stop rejected");
  expect(controller.getSnapshot().session).toMatchObject({ status: "running", activeRunId: "new-run" });
});

it("treats RUN_CHANGED as an obsolete stop only after a newer run is known", async () => {
  controller.acceptRun({ id: "old-run", sessionId: side.id, status: "running" } as AgentRun);
  let failStop!: (error: Error & { code: string }) => void;
  vi.spyOn(agentRuntimeApi, "cancelSession").mockReturnValue(new Promise((_, reject) => { failStop = reject; }));
  const stopping = conversationActions(controller).cancelSessionRun(side.id);
  controller.acceptRun({ id: "new-run", sessionId: side.id, status: "running" } as AgentRun);
  failStop(Object.assign(new Error("Run changed"), { code: "RUN_CHANGED" }));
  await expect(stopping).resolves.toBeUndefined();
  expect(controller.getSnapshot().session).toMatchObject({ status: "running", activeRunId: "new-run" });
});

it("captures an unacknowledged child admission and cancels only its eventual run", async () => {
  let resolveOld!: (value: { run: AgentRun; reused: boolean }) => void;
  let resolveNew!: (value: { run: AgentRun; reused: boolean }) => void;
  vi.spyOn(agentRuntimeApi, "submitRun")
    .mockReturnValueOnce(new Promise(resolve => { resolveOld = resolve; }))
    .mockReturnValueOnce(new Promise(resolve => { resolveNew = resolve; }));
  const cancel = vi.spyOn(agentRuntimeApi, "cancelSession").mockResolvedValue({ session: side } as never);
  const actions = conversationActions(controller);
  const oldSend = actions.submitOrEnqueueSessionInput(side.id, { message: "Old request" });
  const stopping = actions.cancelSessionRun(side.id);
  expect(controller.getSnapshot().session).toMatchObject({ status: "interrupted", activeRunId: null });
  expect(usePendingSubmissionStore.getState().items.side).toBeUndefined();
  expect(cancel).not.toHaveBeenCalled();
  const newSend = actions.submitOrEnqueueSessionInput(side.id, { message: "New request" });
  expect(controller.getSnapshot().session).toMatchObject({ status: "running", activeRunId: null });
  expect(agentRuntimeApi.submitRun).toHaveBeenCalledTimes(1);
  resolveOld({ run: { id: "old-run", sessionId: side.id, status: "running" } as AgentRun, reused: false });
  await oldSend; await stopping;
  resolveNew({ run: { id: "new-run", sessionId: side.id, status: "running" } as AgentRun, reused: false });
  await newSend;
  expect(cancel).toHaveBeenCalledExactlyOnceWith(side.id, "old-run");
  expect(controller.getSnapshot().session).toMatchObject({ status: "running", activeRunId: "new-run" });
  expect(usePendingSubmissionStore.getState().items.side?.message.content).toBe("New request");
});
