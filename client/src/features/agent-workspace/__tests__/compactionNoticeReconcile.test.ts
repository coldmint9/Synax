import { expect, it } from "vitest";
import type {
  AgentRuntimeMessage,
  AgentSession,
  ContextCompactionState,
} from "../../../adapters/transport/agentRuntime";
import {
  reconcileCompactionNotice,
  useAgentSessionStore,
  type ContextCompactionNotice,
} from "../state/agentSessionStore";

const running: ContextCompactionNotice = { status: "running", progress: 45 };

it("keeps a running notice while durable metadata still reports running", () => {
  expect(reconcileCompactionNotice(running, { status: "running", progress: 60 })).toBe(running);
});

it("drops a running notice once durable metadata settled or says nothing", () => {
  expect(reconcileCompactionNotice(running, undefined)).toBeNull();
  expect(reconcileCompactionNotice(running, { status: "completed", originalTokens: 10, compressedTokens: 2, messageCount: 1 })).toBeNull();
  expect(reconcileCompactionNotice(running, { status: "failed", error: "boom" })).toBeNull();
});

it("leaves a settled notice alone", () => {
  const done: ContextCompactionNotice = { status: "completed", originalTokens: 10, compressedTokens: 2, messageCount: 1 };
  expect(reconcileCompactionNotice(done, undefined)).toBe(done);
  expect(reconcileCompactionNotice(null, undefined)).toBeNull();
});

it("settles the durable compaction bar from a terminal event, even in the background", () => {
  useAgentSessionStore.setState({
    ...useAgentSessionStore.getInitialState(),
    selectedSessionId: "another-session",
    sessions: [
      {
        id: "s",
        projectId: "p",
        status: "completed",
        activeRunId: null,
        sessionMetadata: {
          contextCompaction: { id: "cmp", status: "running", startedAt: "", requestId: null },
        },
      } as AgentSession,
    ],
  });
  useAgentSessionStore.getState().applyLiveEvent(
    { type: "context_compacted", stepId: "", originalTokens: 10, compressedTokens: 2, messageCount: 1 },
    "s",
  );
  expect(
    useAgentSessionStore.getState().sessions[0].sessionMetadata?.contextCompaction,
  ).toMatchObject({ id: "cmp", status: "completed" });
});

it("settles a background session's compaction row from its own stream", () => {
  const message = {
    id: "context:run_cmp",
    sessionId: "s",
    runId: "run_cmp",
    stepId: "stp_cmp",
    role: "system",
    content: "上下文已压缩",
    createdAt: "2026-01-01T00:00:00Z",
    metadata: {
      source: "context_compaction",
      contextCompaction: { id: "context:run_cmp", status: "completed" },
    },
  } as AgentRuntimeMessage;
  const state: ContextCompactionState = {
    id: "context:run_cmp",
    status: "completed",
    startedAt: "2026-01-01T00:00:00Z",
    requestId: null,
    compacted: true,
  };
  useAgentSessionStore.setState({
    ...useAgentSessionStore.getInitialState(),
    selectedSessionId: "another-session",
    messages: [],
    sessions: [
      {
        id: "s",
        projectId: "p",
        status: "completed",
        activeRunId: null,
        sessionMetadata: {
          contextCompaction: { id: "cmp", status: "running", startedAt: "", requestId: null },
        },
      } as AgentSession,
    ],
  });

  
  useAgentSessionStore
    .getState()
    .applyLiveEvent({ type: "context_compaction_state", state, message }, "s");

  expect(
    useAgentSessionStore.getState().sessions[0].sessionMetadata?.contextCompaction,
  ).toMatchObject({ id: "context:run_cmp", status: "completed" });
  expect(useAgentSessionStore.getState().messages).toEqual([]);
});

it("ignores another session's compaction event", () => {
  const message = {
    id: "context:run_cmp",
    sessionId: "other",
    runId: "run_cmp",
    stepId: "stp_cmp",
    role: "system",
    content: "正在压缩上下文",
    createdAt: "2026-01-01T00:00:00Z",
    metadata: { source: "context_compaction", contextCompaction: { status: "running" } },
  } as AgentRuntimeMessage;
  useAgentSessionStore.setState({
    ...useAgentSessionStore.getInitialState(),
    selectedSessionId: "s",
    sessions: [
      {
        id: "s",
        projectId: "p",
        status: "completed",
        activeRunId: null,
        sessionMetadata: {},
      } as AgentSession,
    ],
  });

  useAgentSessionStore.getState().applyLiveEvent(
    {
      type: "context_compaction_state",
      state: { status: "running", startedAt: "", requestId: null } as ContextCompactionState,
      message,
    },
    "s",
  );

  expect(
    useAgentSessionStore.getState().sessions[0].sessionMetadata?.contextCompaction,
  ).toBeUndefined();
});
