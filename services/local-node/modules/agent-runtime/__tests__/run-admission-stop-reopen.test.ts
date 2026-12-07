









import { beforeEach, expect, it } from "vitest";
import { executorInput, resetAgentRuntimeFixtures } from "./agent-runtime-fixtures.js";
import { agentSessionRuntime } from "../session-runtime.js";
import { agentRuntimeStore as store } from "../session-store.js";
import { inputQueueRuntime } from "../input-queue-runtime.js";
import { acceptRuntimeRunAuthoritative } from "../run-admission.js";

const STOP = {
  at: "2026-11-23T01:21:29.714Z",
  reason: "User requested session stop.",
};

beforeEach(resetAgentRuntimeFixtures);

function pausedSession() {
  const session = agentSessionRuntime.create(executorInput);
  store.updateSession(session.id, { status: "interrupted", activeRunId: null });
  store.updateSessionMetadata(session.id, { manualStop: STOP });
  return session;
}

it("reopens the session when the user submits a new turn", async () => {
  const session = pausedSession();
  await acceptRuntimeRunAuthoritative(
    session.id,
    { message: "again" },
    "reopen-user-turn",
    "turn",
    undefined,
    "user",
    undefined,
    { engine: false },
  );
  expect(store.getSession(session.id).sessionMetadata?.manualStop ?? null).toBeNull();
});

it("reopens the session for a bare continue that heals it", async () => {
  const session = pausedSession();
  await acceptRuntimeRunAuthoritative(
    session.id,
    {},
    "reopen-healing-continue",
    "continue",
    undefined,
    "agent",
    undefined,
    { engine: false },
  );
  expect(store.getSession(session.id).sessionMetadata?.manualStop ?? null).toBeNull();
});

it("reopens the session when a queued user message finally runs", async () => {
  const session = pausedSession();
  const [queued] = await inputQueueRuntime.enqueue(session.id, {
    message: "typed while busy",
    messageSource: "user",
  });
  await acceptRuntimeRunAuthoritative(
    session.id,
    { message: queued.message },
    "reopen-queued-user",
    "turn",
    queued,
    "agent",
    undefined,
    { engine: false },
  );
  expect(store.getSession(session.id).sessionMetadata?.manualStop ?? null).toBeNull();
});

it("keeps the stop fence for an agent-driven continuation", async () => {
  const session = pausedSession();
  await acceptRuntimeRunAuthoritative(
    session.id,
    { message: "automatic continuation" },
    "reopen-agent-turn",
    "turn",
    undefined,
    "agent",
    undefined,
    { engine: false },
  );
  expect(store.getSession(session.id).sessionMetadata?.manualStop).toMatchObject({
    reason: STOP.reason,
  });
});
