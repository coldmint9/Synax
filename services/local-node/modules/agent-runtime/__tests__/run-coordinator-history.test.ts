import http from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { updateGlobalConfig } from "../../../infrastructure/runtime/config/config-store.js";
import { agentRuntimeRoutes } from "../../../transport/http/agent-runtime/index.js";
import { RunCoordinator } from "../run-coordinator.js";
import { agentSessionRuntime } from "../session-runtime.js";
import { agentRuntimeStore } from "../session-store.js";
import { runtimeFacade } from "../sidecar/runtime-facade.js";
import { resetAgentRuntimeFixtures } from "./agent-runtime-fixtures.js";
import { selectV3TestHistory } from "../../../../test-fixtures/rust-runtime.js";
import * as defaultWorkflow from "../default-workflow-skill.js";
import type { AgentRuntimeMessage } from "../contracts.js";

selectV3TestHistory();

let root: string;
let provider: http.Server;
let coordinator: RunCoordinator;
let sessionId: string;
let replyGate: Promise<void> | undefined;

function transcript(messages: unknown[]): AgentRuntimeMessage[] {
  return (messages as AgentRuntimeMessage[]).filter(message => message.role === "user" || message.role === "assistant");
}

beforeEach(async () => {
  vi.stubEnv("SYNAX_AGENT_SESSION_IN_PROCESS", "1");
  vi.spyOn(defaultWorkflow, "resolveDefaultWorkflowSkill").mockReturnValue(undefined);
  await resetAgentRuntimeFixtures();
  root = await mkdtemp(path.join(os.tmpdir(), "synax-history-checkpoints-"));
  coordinator = new RunCoordinator();
  replyGate = undefined;
  let round = 0;
  provider = http.createServer(async (request, response) => {
    for await (const _ of request) {  }
    response.writeHead(200, { "content-type": "text/event-stream" });
    response.write(`data: ${JSON.stringify({ id: "fixture", object: "chat.completion.chunk", model: "fixture",
      choices: [{ index: 0, delta: { content: `Reply ${++round}` }, finish_reason: null }] })}\n\n`);
    await replyGate;
    response.write(`data: ${JSON.stringify({ id: "fixture", object: "chat.completion.chunk", model: "fixture",
      choices: [{ index: 0, delta: {}, finish_reason: "stop" }] })}\n\n`);
    response.end("data: [DONE]\n\n");
  });
  await new Promise<void>(resolve => provider.listen(0, "127.0.0.1", resolve));
  updateGlobalConfig({ defaultApiProviderId: "openai", providerConnections: { openai: {
    providerId: "openai", apiKey: "fixture", baseUrl: `http://127.0.0.1:${(provider.address() as { port: number }).port}/v1`,
    extra: { kind: "api", apiFormat: "openai", model: "fixture" },
  } } }, "history-checkpoint-test");
  sessionId = agentSessionRuntime.create({ projectId: "project-alpha", profileId: "executor", prompt: "Answer", workDir: root, permissionTier: "unrestricted" }).id;
});

afterEach(async () => {
  await coordinator?.interrupt(sessionId, "Test cleanup");
  await coordinator?.waitForIdle();
  provider?.closeAllConnections();
  await new Promise<void>(resolve => provider.close(() => resolve()));
  await rm(root, { recursive: true, force: true });
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

it("forks the complete conversation once through Rust even from an earlier checkpoint", async () => {
  await coordinator.submitAsync(sessionId, { message: "First question" }, "fork-first");
  await coordinator.waitForIdle();
  const [checkpoint] = await runtimeFacade.listHistoryCheckpoints(sessionId);
  await coordinator.submitAsync(sessionId, { message: "Second question" }, "fork-second");
  await coordinator.waitForIdle();
  const source = await runtimeFacade.listMessageHistory(sessionId) as Array<{ id: string; content: string }>;
  const revision = (await runtimeFacade.historyHeadAuthoritative(sessionId)).revision;
  const payload = { checkpointId: checkpoint.id, revision, requestId: "complete-fork-request", includeFiles: false, workspaceMode: "reuse_worktree" };
  const send = () => agentRuntimeRoutes.request(`/sessions/${sessionId}/history/fork`, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(payload),
  });
  const historyCommand = runtimeFacade.historyCommand.bind(runtimeFacade);
  let lostAcknowledgement = false;
  const lostReply = vi.spyOn(runtimeFacade, "historyCommand").mockImplementation(async input => {
    const result = await historyCommand(input);
    if (input.operation === "fork_copy" && !lostAcknowledgement) {
      lostAcknowledgement = true;
      throw new Error("Simulated lost fork acknowledgement after commit");
    }
    return result;
  });
  const [response, concurrent] = await Promise.all([send(), send()]);
  lostReply.mockRestore();
  expect(lostAcknowledgement).toBe(true);
  const result = await response.json();
  expect(response.status, JSON.stringify(result)).toBe(201);
  const targetId = result.sessionId;
  expect(result.session.title).toBe("Answer(2)");
  expect((await runtimeFacade.sessionSummaryAuthoritative(targetId)).title).toBe("Answer(2)");
  expect(concurrent.status).toBe(201);
  expect((await concurrent.json()).sessionId).toBe(targetId);
  const copied = await runtimeFacade.listMessageHistory(targetId) as Array<{ id: string; content: string; sessionId: string }>;
  expect(copied.map(message => message.content)).toEqual(source.map(message => message.content));
  expect(transcript(copied).map(message => message.content)).toEqual(["First question", "Reply 1", "Second question", "Reply 2"]);
  expect(copied.every(message => message.sessionId === targetId)).toBe(true);
  expect(copied.every(message => !source.some(original => original.id === message.id))).toBe(true);
  const retry = await send();
  expect(retry.status).toBe(201);
  expect((await retry.json()).sessionId).toBe(targetId);
  const secondFork = await agentRuntimeRoutes.request(`/sessions/${sessionId}/history/fork`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ ...payload, requestId: "second-fork-request" }),
  });
  expect(secondFork.status).toBe(201);
  expect((await secondFork.json()).session.title).toBe("Answer(3)");
  await runtimeFacade.sessionPatch(targetId, "simulate-lost-fork-header", { sessionMetadata: {
    forkPreparing: true, forkCopyComplete: false, forkHostId: "previous-process", forkRequestId: payload.requestId,
  } });
  const { recoverRuntimeSession } = await import("../runtime-recovery.js");
  await recoverRuntimeSession("replacement-process", targetId);
  expect((await runtimeFacade.sessionSummaryAuthoritative(targetId)).sessionMetadata?.forkCopyComplete).toBe(true);
  await agentRuntimeStore.hydrateSession(targetId, true);
  const continued = await coordinator.submitAsync(targetId, { message: "Continue the fork" }, "fork-continue");
  await coordinator.waitForIdle();
  expect(agentRuntimeStore.getRun(continued.run.id).status).toBe("completed");
  expect(await runtimeFacade.listMessageHistory(sessionId)).toEqual(source);
  expect(transcript(await runtimeFacade.listMessageHistory(targetId))).toHaveLength(6);
}, 40_000);

it("saves Rust reply boundaries and restores the first reply after a later round", async () => {
  const first = await coordinator.submitAsync(sessionId, { message: "First question" }, "first");
  await coordinator.waitForIdle();
  expect(agentRuntimeStore.getRun(first.run.id).status).toBe("completed");
  const [checkpoint] = await runtimeFacade.listHistoryCheckpoints(sessionId);
  expect(checkpoint).toMatchObject({ metadata: { kind: "reply", sessionId } });
  const firstMessages = await runtimeFacade.listMessageHistory(sessionId);

  const second = await coordinator.submitAsync(sessionId, { message: "Second question" }, "second");
  await coordinator.waitForIdle();
  expect(agentRuntimeStore.getRun(second.run.id).status).toBe("completed");
  const response = await agentRuntimeRoutes.request(`/sessions/${sessionId}/checkpoints`);
  expect(response.status).toBe(200);
  const summary = await response.json();
  expect(summary.rollbackEnabled).toBe(true);
  expect(summary.checkpoints).toHaveLength(2);
  expect(summary.checkpoints.find((item: { id: string }) => item.id === checkpoint.id))
    .toMatchObject({ available: true, hasLaterHistory: true });

  const preview = await runtimeFacade.previewHistoryAuthoritative(sessionId, checkpoint.id, false);
  expect(preview).toMatchObject({ canApply: true,
    removedMessages: (await runtimeFacade.listMessageHistory(sessionId)).length - firstMessages.length,
  });
  await runtimeFacade.applyHistoryAuthoritative({ sessionId, checkpointId: checkpoint.id,
    revision: preview.revision, requestId: "restore-first", action: "rollback", includeFiles: false });
  expect(await runtimeFacade.listMessageHistory(sessionId)).toEqual(firstMessages);

  
  await agentRuntimeStore.hydrateSession(sessionId, true);
  expect(await runtimeFacade.listMessageHistory(sessionId)).toEqual(firstMessages);
  const third = await coordinator.submitAsync(sessionId, { message: "Replacement question" }, "third");
  await coordinator.waitForIdle();
  expect(agentRuntimeStore.getRun(third.run.id).status).toBe("completed");
  const messages = transcript(await runtimeFacade.listMessageHistory(sessionId));
  expect(messages.map(message => message.content)).toEqual(["First question", "Reply 1", "Replacement question", "Reply 3"]);
  const checkpoints = await runtimeFacade.listHistoryCheckpoints(sessionId);
  const latest = messages.find(message => message.role === "assistant" && message.content === "Reply 3")!;
  expect(checkpoints).toContainEqual(expect.objectContaining({ metadata: expect.objectContaining({ messageId: latest.id }) }));
}, 30_000);

it("edits a user message without input checkpoints, removes later execution, and resends once", async () => {
  await coordinator.submitAsync(sessionId, { message: "First question" }, "first");
  await coordinator.waitForIdle();
  const firstMessages = await runtimeFacade.listMessageHistory(sessionId);
  await coordinator.submitAsync(sessionId, { message: "Second question" }, "second");
  await coordinator.waitForIdle();
  const messages = await runtimeFacade.listMessageHistory(sessionId) as Array<{id:string;content:string}>;
  const target = messages.find(message=>message.content === "Second question")!;
  
  for (const checkpoint of await runtimeFacade.listHistoryCheckpoints(sessionId))
    await runtimeFacade.historyCommand({sessionId,requestId:`unpin:${checkpoint.id}`,operation:'unpin',payload:{pinId:checkpoint.id}});
  const edit = {sessionId,messageId:target.id,message:'Replacement question',requestId:'edit-second'};
  const edited = await runtimeFacade.editMessageAuthoritative(edit);
  expect(edited.input.message).toBe('Replacement question');
  expect(await runtimeFacade.listMessageHistory(sessionId)).toEqual(firstMessages);
  expect(await runtimeFacade.listHistoryObjects(sessionId,'list_runs')).toHaveLength(1);
  await agentRuntimeStore.hydrateSession(sessionId,true);
  expect(await runtimeFacade.listMessageHistory(sessionId)).toEqual(firstMessages);
  const replacement = await coordinator.submitAsync(sessionId,edited.input,'resend');
  await coordinator.waitForIdle();
  expect(agentRuntimeStore.getRun(replacement.run.id).status).toBe('completed');
  expect(transcript(await runtimeFacade.listMessageHistory(sessionId)).map(item=>item.content))
    .toEqual(['First question','Reply 1','Replacement question','Reply 3']);
  const retry = await runtimeFacade.editMessageAuthoritative(edit);
  expect(retry.input).toEqual(edited.input);
  expect(transcript(await runtimeFacade.listMessageHistory(sessionId))).toHaveLength(4);
  await expect(runtimeFacade.editMessageAuthoritative({...edit,message:'Different'})).rejects.toMatchObject({code:'REQUEST_CONFLICT'});
},30_000);

it("edits the first user message and keeps workspace files", async () => {
  await coordinator.submitAsync(sessionId,{message:'First question'},'first');
  await coordinator.waitForIdle();
  const [original] = await runtimeFacade.listMessageHistory(sessionId) as Array<import('../contracts.js').AgentRuntimeMessage>;
  const {writeFile,readFile}=await import('node:fs/promises');
  const file=path.join(root,'keep.txt');
  await writeFile(file,'User work');
  const edited=await runtimeFacade.editMessageAuthoritative({sessionId,messageId:original.id,message:'New first question',requestId:'edit-first'});
  expect(edited.input.message).toBe('New first question');
  expect(await runtimeFacade.listMessageHistory(sessionId)).toEqual([]);
  expect(await readFile(file,'utf8')).toBe('User work');
  await agentRuntimeStore.hydrateSession(sessionId,true);
  expect(await runtimeFacade.listMessageHistory(sessionId)).toEqual([]);
  const session=await runtimeFacade.sessionSummaryAuthoritative(sessionId);
  expect(session.contextSnapshotId).toBeNull();
  expect(session.sessionMetadata?.nativeBackend).toBeNull();
},30_000);

it('delivers text while the provider is still streaming and settles identical history', async () => {
  let release!: () => void;
  replyGate = new Promise<void>(resolve => { release = resolve; });
  try {
    const accepted = await coordinator.submitAsync(sessionId, { message: 'Immediate response' }, 'realtime-stalled-write');
    const readTail = () => runtimeFacade.sessionTail({ sessionId, runId: accepted.run.id, after: 0, textAfter: 0 });
    const live = await vi.waitFor(async () => {
      const snapshot = await readTail();
      expect(snapshot.text?.delta).toBe('Reply 1');
      expect(snapshot.state).toBe('streaming_text');
      return snapshot;
    }, { timeout: 5000 });
    expect(coordinator.isActive(sessionId)).toBe(true);
    expect(transcript(await runtimeFacade.listMessageHistory(sessionId)).map(message => message.role)).toEqual(['user']);
    release();
    await coordinator.waitForIdle();
    const messages = transcript(await runtimeFacade.listMessageHistory(sessionId));
    expect(messages.filter(message => message.role === 'assistant').map(message => message.content)).toEqual([live.text!.delta]);
    const replay = await readTail();
    expect(replay.state).toBe('finished');
    expect(replay.events.filter(event => event.kind === 'message_delta')).toHaveLength(1);
  } finally { release(); }
}, 15_000);

it("keeps the turn references on the message an edit rewrites", async () => {
  const reference = { kind: "skill" as const, id: "synax-builtin/synax-explore" };
  
  
  const referencesSessionId = agentSessionRuntime.create({
    projectId: "project-alpha", profileId: "executor", prompt: "Answer", workDir: root,
    permissionTier: "unrestricted",
  }).id;
  const storedReferences = async () =>
    (await runtimeFacade.listMessageHistory(referencesSessionId) as Array<import('../contracts.js').AgentRuntimeMessage>)
      .map(message => ({ id: message.id, content: message.content, references: message.metadata?.references }));
  try {
    await coordinator.submitAsync(referencesSessionId, { message: "First question", references: [reference] }, "references-first");
    await coordinator.waitForIdle();
    const original = (await storedReferences()).find(message => message.content === "First question")!;
    expect(original.references).toEqual([expect.objectContaining({ kind: "skill", id: reference.id })]);

    const edited = await runtimeFacade.editMessageAuthoritative({
      sessionId: referencesSessionId, messageId: original.id,
      message: "Rewritten question", requestId: "references-edit",
    });
    expect(edited.input.message).toBe("Rewritten question");
    expect(edited.input.references).toEqual([expect.objectContaining({ kind: "skill", id: reference.id })]);

    await coordinator.submitAsync(referencesSessionId, edited.input, "references-resend");
    await coordinator.waitForIdle();
    const rewritten = (await storedReferences()).find(message => message.content === "Rewritten question")!;
    expect(rewritten.references).toEqual([expect.objectContaining({ kind: "skill", id: reference.id })]);
  } finally {
    await coordinator.interrupt(referencesSessionId, "Test cleanup");
    await coordinator.waitForIdle();
  }
}, 30_000);
