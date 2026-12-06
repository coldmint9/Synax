import { afterEach, expect, it, vi } from "vitest";
import {
  RuntimeFacade,
  SESSION_PROTOCOL_VERSION,
  type SessionSubmitRequest,
} from "./runtime-facade.js";
import type { RuntimeSidecarClient } from "./sidecar-client.js";
import { isSessionManagementOperation } from "./sidecar-client.js";

const encode = (value: unknown) => new TextEncoder().encode(JSON.stringify(value));
const receipt = {
  sessionId: "s_1",
  runId: "r_1",
  loopId: "aloop_1",
  accepted: true,
};

function fakeClient(state: unknown = receipt) {
  const controlCommand = vi.fn(async () => ({
    stateJson: encode(state),
    epoch: 0,
    revision: 0,
  }));
  const snapshot = vi.fn(async () => ({ epoch: 9, revision: 9 }));
  const connect = vi.fn(async () => ({ capabilities: [] }));
  return {
    controlCommand,
    snapshot,
    connect,
    client: { controlCommand, snapshot, connect } as unknown as RuntimeSidecarClient,
  };
}

const submitRequest = (): SessionSubmitRequest => ({
  sessionId: "s_1",
  runId: "r_1",
  requestId: "submit:1",
  protocolVersion: SESSION_PROTOCOL_VERSION,
  mode: "new",
  input: {
    message: "hello",
    contentParts: [{ type: "text", text: "hello" }],
    model: "gpt-test",
    reasoningEffort: "high",
  },
  provider: {
    apiFormat: "openai",
    baseUrl: "http://127.0.0.1:1/v1",
    model: "gpt-test",
    apiKey: "secret",
  },
  policy: {
    workspaceRoot: "/workspace",
    access: "workspaceWrite",
    approval: "onRisk",
  },
  context: {
    systemPrompt: "system",
    prompt: [{ role: "user", content: "earlier" }],
    skills: [],
    memory: {},
    flow: {},
    references: [],
  },
  tools: [
    {
      name: "file.read",
      route: "native",
      description: "Read a file",
      inputSchema: { type: "object" },
      modelSchema: { type: "object" },
    },
  ],
  persist: true,
  runDocument: {
    id: "r_1",
    sessionId: "s_1",
    status: "queued",
    startedAt: "2026-11-17T00:00:00.000Z",
  },
  epoch: 2,
  revision: 5,
});
afterEach(() => vi.restoreAllMocks());

it("submits one unfenced control command carrying the design payload", async () => {
  const remote = fakeClient();
  const facade = new RuntimeFacade(() => remote.client);
  const request = submitRequest();

  await expect(facade.sessionSubmit(request)).resolves.toEqual(receipt);

  expect(remote.controlCommand).toHaveBeenCalledExactlyOnceWith({
    sessionId: "s_1",
    requestId: "submit:1",
    epoch: 0,
    revision: 0,
    operation: "session_submit",
    payload: request,
  });
  
  expect(remote.snapshot).not.toHaveBeenCalled();
  expect(remote.connect).not.toHaveBeenCalled();
});

it("stamps the current protocol version on the wire", async () => {
  const remote = fakeClient();
  const facade = new RuntimeFacade(() => remote.client);

  await facade.sessionSubmit({
    ...submitRequest(),
    protocolVersion: SESSION_PROTOCOL_VERSION + 1,
  });

  expect(remote.controlCommand).toHaveBeenCalledWith(
    expect.objectContaining({
      payload: expect.objectContaining({
        protocolVersion: SESSION_PROTOCOL_VERSION,
      }),
    }),
  );
});

it("stops a loop by id and reads the success the sidecar returns", async () => {
  const remote = fakeClient({ ok: true });
  const facade = new RuntimeFacade(() => remote.client);

  await expect(
    facade.sessionStop({ sessionId: "s_1", requestId: "stop:1", loopId: "aloop_1" }),
  ).resolves.toEqual({ ok: true });

  expect(remote.controlCommand).toHaveBeenCalledExactlyOnceWith({
    sessionId: "s_1",
    requestId: "stop:1",
    epoch: 0,
    revision: 0,
    operation: "session_stop",
    payload: { loopId: "aloop_1" },
  });
  expect(remote.snapshot).not.toHaveBeenCalled();
});

it("keeps session control reachable for a session the sidecar cannot replay", () => {
  
  expect(isSessionManagementOperation("control_command", "session_submit")).toBe(true);
  expect(isSessionManagementOperation("control_command", "session_stop")).toBe(true);
  
  expect(isSessionManagementOperation("control_command", "session_answer_permission")).toBe(false);
  expect(isSessionManagementOperation("control_command", "session_answer_interaction")).toBe(false);
});

it("answers a parked permission without reading a fence", async () => {
  const answered = {
    sessionId: "s_1",
    runId: "r_1",
    loopId: "aloop_1",
    resumed: true,
  };
  const remote = fakeClient(answered);
  const facade = new RuntimeFacade(() => remote.client);

  await expect(
    facade.sessionAnswerPermission({
      sessionId: "s_1",
      requestId: "permission-answer:pd_1:once",
      permissionId: "pd_1",
      reply: "once",
      message: "go ahead",
    }),
  ).resolves.toEqual(answered);

  expect(remote.controlCommand).toHaveBeenCalledExactlyOnceWith({
    sessionId: "s_1",
    requestId: "permission-answer:pd_1:once",
    epoch: 0,
    revision: 0,
    operation: "session_answer_permission",
    payload: { permissionId: "pd_1", reply: "once", message: "go ahead" },
  });
  expect(remote.snapshot).not.toHaveBeenCalled();
});

it("answers an interaction with the revision the user saw", async () => {
  const answered = {
    sessionId: "s_1",
    runId: "r_1",
    loopId: "aloop_1",
    resumed: true,
    replayed: false,
  };
  const remote = fakeClient(answered);
  const facade = new RuntimeFacade(() => remote.client);
  const reply = { revision: 3, action: "submit", answers: { q1: "yes" } };

  await expect(
    facade.sessionAnswerInteraction({
      sessionId: "s_1",
      requestId: "interaction-answer:hitl_1:3:submit",
      interactionId: "hitl_1",
      revision: 3,
      reply,
    }),
  ).resolves.toEqual(answered);

  expect(remote.controlCommand).toHaveBeenCalledExactlyOnceWith({
    sessionId: "s_1",
    requestId: "interaction-answer:hitl_1:3:submit",
    epoch: 0,
    revision: 0,
    operation: "session_answer_interaction",
    payload: { interactionId: "hitl_1", revision: 3, reply },
  });
});
