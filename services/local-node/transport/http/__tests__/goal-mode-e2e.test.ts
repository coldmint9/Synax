import http from "node:http";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetAgentRuntimeFixtures } from "../../../modules/agent-runtime/__tests__/agent-runtime-fixtures.js";
import { agentSessionRuntime } from "../../../modules/agent-runtime/session-runtime.js";
import { agentRuntimeStore } from "../../../modules/agent-runtime/session-store.js";
import { ensureSynaxAgentRegistered } from "../../../modules/agent-runtime/synax/index.js";
import { setFlowAgentToolHandler } from "../../../modules/agent-runtime/tools/flow-tools.js";





const fixture = vi.hoisted(() => ({ baseUrl: "" }));

vi.mock("../../../infrastructure/llm-runtime/provider-check.js", () => ({
  assertLlmProviderConfigured: vi.fn(),
}));
vi.mock("../../../infrastructure/llm-runtime/gateway.js", () => {
  const selection = async () => ({
    providerId: "fixture", modelId: "model", apiFormat: "openai",
    provider: { id: "fixture", label: "Fixture", models: [], npm: "@ai-sdk/openai-compatible", env: [] },
    modelDef: { id: "model", label: "Model" },
    config: { providerId: "fixture", apiKey: "local", baseUrl: fixture.baseUrl },
  });
  return {
    createGatewayStream: vi.fn(), createGatewayStreamForSelection: vi.fn(),
    resolveGatewaySelection: vi.fn(selection),
  };
});

type Reply = { text: string } | { tool: string; args: Record<string, unknown> };
type WireBody = { messages: Array<{ role: string; content: unknown }>; tools?: Array<{ function: { name: string } }> };
let provider: http.Server;
let script: Array<Reply | ((body: WireBody) => Reply)>;
let fallback: Reply;
let deliveryFixtureDir: string | undefined;
const calls: WireBody[] = [];

function reply(response: http.ServerResponse, body: WireBody, answer: Reply) {
  response.writeHead(200, { "content-type": "text/event-stream" });
  const send = (delta: unknown, finish: string | null = null) => response.write(`data: ${JSON.stringify({
    id: "goal-fixture", object: "chat.completion.chunk", model: "model", created: 0,
    choices: [{ index: 0, delta, finish_reason: finish }],
  })}\n\n`);
  if ("text" in answer) {
    send({ content: answer.text });
    send({}, "stop");
  } else {
    const name = body.tools?.map(tool => tool.function.name).find(name => name === answer.tool.replaceAll(".", "_"));
    if (!name) {
      
      send({ content: `${answer.tool} is not mounted: ${body.tools?.map(tool => tool.function.name).join(", ")}` });
      send({}, "stop");
      response.end("data: [DONE]\n\n");
      return;
    }
    send({ tool_calls: [{ index: 0, id: `call_${calls.length}`, type: "function", function: { name, arguments: JSON.stringify(answer.args) } }] });
    send({}, "tool_calls");
  }
  response.end("data: [DONE]\n\n");
}

async function snapshot(sessionId: string) {
  const { runtimeFacade } = await import("../../../modules/agent-runtime/sidecar/runtime-facade.js");
  return runtimeFacade.uiSnapshotAuthoritative(sessionId);
}
async function timeoutDetail(sessionId: string, value: unknown): Promise<string> {
  const state = await snapshot(sessionId);
  const parts = [
    JSON.stringify(value)?.slice(0, 600),
    `session ${state.session.status}`,
    `run ${state.run?.status}/${state.run?.stopReason ?? "none"}`,
  ];
  try {
    await agentRuntimeStore.hydrateSession(sessionId, true);
    const runs = agentRuntimeStore.listRuns(sessionId).map(run => `${run.status}/${run.stopReason ?? "none"}`);
    const calls = agentRuntimeStore.listToolCalls(sessionId).map(call => `${call.toolId}:${call.status}${call.error ? `:${call.error}` : ""}`);
    parts.push(`runs ${runs.join(",") || "none"}`, `tools ${calls.join(",") || "none"}`);
  } catch {
    
  }
  return parts.join(" · ");
}
async function waitFor<T>(sessionId: string, read: () => Promise<T>, ok: (value: T) => boolean, label: string, timeoutMs = 30_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await read();
    if (ok(value)) return value;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${label}: ${await timeoutDetail(sessionId, value)}`);
    await new Promise(resolve => setTimeout(resolve, 100));
  }
}
const goalOf = async (sessionId: string) =>
  (await snapshot(sessionId)).session.sessionMetadata?.goal as Record<string, unknown> | undefined;
const summaryStatus = (goal: Record<string, unknown> | undefined) => {
  const summary = goal?.summary;
  return summary && typeof summary === "object" && "status" in summary ? (summary as { status: unknown }).status : undefined;
};
const settled = (value: { session: { status: string; activeRunId?: string | null } }) =>
  !value.session.activeRunId && !["running", "queued", "stopping"].includes(value.session.status);

async function expectFinalAnswer(sessionId: string, text: string) {
  await agentRuntimeStore.hydrateSession(sessionId, true);
  const reply = agentRuntimeStore.listMessages(sessionId).filter(message => message.role === "assistant").at(-1);
  expect(reply?.content).toBe(text);
}

async function startTurn(message: string, sessionMetadata: Record<string, unknown> = { mode: "goal" }) {
  const { agentRuntimeRoutes } = await import("../agent-runtime/index.js");
  const session = agentSessionRuntime.create({
    projectId: "project-alpha", workDir: process.cwd(), profileId: "synax", prompt: message,
    sessionMetadata,
  });
  await agentRuntimeStore.flushSession(session.id);
  const accepted = await agentRuntimeRoutes.request(`http://localhost/sessions/${session.id}/runs`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ message, requestId: crypto.randomUUID(), mode: "turn" }),
  });
  expect(accepted.status).toBe(202);
  return { session, routes: agentRuntimeRoutes };
}

const goalTool = (args: Record<string, unknown>): Reply => ({ tool: "goal.update", args });
const define = (criterion: string): Reply => goalTool({ action: "define", doneWhen: criterion, acceptanceCriteria: [criterion] });
const review = (...items: Array<Record<string, string>>): Reply => ({ tool: "acceptance.review", args: { items } });
const readManifest: Reply = { tool: "file.read", args: { path: "package.json" } };
const discoverBrowser: Reply = { tool: "agent.discover", args: { query: "playwright" } };
const listMcp: Reply = { tool: "mcp.list", args: {} };
const deliveryCriterion = "Run the new test and observe it pass";

async function deliveryFixture() {
  await mkdir(".tmp", { recursive: true });
  deliveryFixtureDir = await mkdtemp(".tmp/turn-acceptance-");
  const path = `${deliveryFixtureDir}/delivery.test.cjs`;
  const content = 'require("node:test")("delivery runs", () => require("node:assert/strict").equal(6 * 7, 42));\n';
  const write: Reply = { tool: "file.write", args: { path, content } };
  const check: Reply = { tool: "bash", args: { command: `node --test ${path}`, verification: true } };
  return { path, content, write, check };
}

describe("workflow acceptance end to end", () => {
  beforeEach(async () => {
    vi.stubEnv("SYNAX_SESSION_ENGINE", "rust");
    await resetAgentRuntimeFixtures();
    ensureSynaxAgentRegistered();
    calls.length = 0;
    script = [];
    fallback = { text: "" };
    provider = http.createServer(async (request, response) => {
      let raw = "";
      for await (const chunk of request) raw += chunk;
      const body = JSON.parse(raw) as WireBody;
      calls.push(body);
      const next = script.shift() ?? fallback;
      reply(response, body, typeof next === "function" ? next(body) : next);
    });
    await new Promise<void>(resolve => provider.listen(0, "127.0.0.1", resolve));
    fixture.baseUrl = `http://127.0.0.1:${(provider.address() as { port: number }).port}/v1`;
  });
  afterEach(async () => {
    setFlowAgentToolHandler(null);
    if (deliveryFixtureDir) await rm(deliveryFixtureDir, { recursive: true, force: true });
    deliveryFixtureDir = undefined;
    vi.unstubAllEnvs();
    provider.closeAllConnections();
    await new Promise<void>(resolve => provider.close(() => resolve()));
  });

  it("answers a capability lookup directly after agent.discover and mcp.list", async () => {
    const answer = "Here is what the capability catalogs list.";
    script = [
      discoverBrowser, listMcp, { text: answer },
      review({ criterion: "Read the directories", status: "passed", evidence: "Read both capability catalogs." }),
      { text: "The catalogs were reviewed separately." },
    ];
    const { session } = await startTurn("Which browser tools are listed?", { mode: "chat" });
    await waitFor(session.id, () => snapshot(session.id), settled, "catalog lookup settled");
    await expectFinalAnswer(session.id, answer);
    const toolCalls = agentRuntimeStore.listToolCalls(session.id);
    expect(toolCalls).toEqual(expect.arrayContaining([
      expect.objectContaining({ toolId: "agent_discover", status: "completed" }),
      expect.objectContaining({ toolId: "mcp_list", status: "completed" }),
    ]));
    expect(calls).toHaveLength(3);
  }, 60_000);

  it("refuses completion after a change until the required check passes", async () => {
    const { path, content, write, check } = await deliveryFixture();
    const answer = "Added the test and ran it successfully.";
    script = [
      write, { text: "The test is complete without running it." }, check, { text: answer },
      review({ criterion: deliveryCriterion, status: "passed", evidence: "The fixture test exited zero." }),
      { text: answer },
    ];
    const { session } = await startTurn(`Add ${path} and run it with node --test.`, {
      mode: "chat", permissionTier: "unrestricted",
    });
    await waitFor(session.id, () => snapshot(session.id), settled, "checked change settled");
    await expectFinalAnswer(session.id, answer);
    expect(await readFile(path, "utf8")).toBe(content);
    const toolCalls = agentRuntimeStore.listToolCalls(session.id);
    expect(toolCalls.find(call => call.toolId === "bash")?.outputRef).toMatchObject({ result: { exitCode: 0 } });
    expect(calls).toHaveLength(4);
  }, 60_000);

  it("keeps passing evidence current after a catalog lookup", async () => {
    const { path, write, check } = await deliveryFixture();
    const answer = "The new test passes, and I checked the tool catalog.";
    script = [
      write, check, listMcp, { text: answer },
      review({ criterion: deliveryCriterion, status: "passed", evidence: "The fixture test exited zero." }),
      { text: "The test and catalog were reviewed separately." },
    ];
    const { session } = await startTurn(`Add ${path}, run it with node --test, and check the tool catalog.`, {
      mode: "chat", permissionTier: "unrestricted",
    });
    await waitFor(session.id, () => snapshot(session.id), settled, "verified change and catalog lookup settled");
    await expectFinalAnswer(session.id, answer);
    expect(agentRuntimeStore.listToolCalls(session.id).find(call => call.toolId === "bash")?.outputRef)
      .toMatchObject({ result: { exitCode: 0 } });
    expect(calls).toHaveLength(4);
  }, 60_000);

  it("requires fresh evidence after the delivery changes again", async () => {
    const { path, content, write, check } = await deliveryFixture();
    const passed = review({ criterion: deliveryCriterion, status: "passed", evidence: "The new test exited zero." });
    const updatedContent = content.replace("6 * 7", "7 * 6");
    const rewrite: Reply = { tool: "bash", args: { command: `printf '%s' '${updatedContent}' > ${path}` } };
    const answer = "Ran the new version of the test and it passed.";
    script = [
      write,
      review({ criterion: deliveryCriterion, status: "pending" }),
      { text: "The check is still pending." },
      check,
      passed,
      rewrite,
      { text: "The result from before the edit should be enough." },
      check,
      passed,
      { text: answer },
    ];
    const { session } = await startTurn(`Add ${path} and run it after every edit.`, {
      mode: "chat", permissionTier: "unrestricted",
    });
    const result = await waitFor(session.id, () => snapshot(session.id), settled, "chat settled");
    expect(result.run?.stopReason).toBe("completed");
    await expectFinalAnswer(session.id, answer);
    expect(await readFile(path, "utf8")).toBe(updatedContent);
    expect(agentRuntimeStore.listToolCalls(session.id).filter(call => call.toolId === "bash")).toHaveLength(3);
    expect(calls).toHaveLength(10);
    const prompts = JSON.stringify(calls);
    expect(prompts).toContain("Acceptance still has actionable work");
    expect(prompts).toContain("The delivery changed after the last acceptance review");
  }, 60_000);

  it("reports a concrete chat blocker after completing other actionable checks", async () => {
    const version = "Read the local version";
    const deployed = "Compare it with the deployed version";
    const blocker = {
      criterion: deployed, status: "blocked", evidence: "The release endpoint returned HTTP 401.",
      reason: "Reading the release requires staging access.",
    };
    script = [
      readManifest,
      review({ criterion: version, status: "pending" }, blocker),
      { text: "I can't read the deployed version, so stopping here." },
      review({ criterion: version, status: "passed", evidence: "Read version in package.json." }),
      { text: "Verified the local version. The staging release endpoint returned HTTP 401 and requires staging access." },
    ];
    const { session } = await startTurn("Verify local and staging versions.", { mode: "chat" });
    const result = await waitFor(session.id, () => snapshot(session.id), settled, "chat settled with a blocker");
    expect(result.run?.metadata.turnAcceptance).toMatchObject({ items: [{ criterion: version, status: "passed" }, blocker] });
    await expectFinalAnswer(session.id, "Verified the local version. The staging release endpoint returned HTTP 401 and requires staging access.");
    expect(calls).toHaveLength(5);
    expect(JSON.stringify(calls)).toContain("Acceptance still has actionable work");
  }, 60_000);

  it("rejects an early Flow delivery and accepts a checked result from the executor", async () => {
    const staged = vi.fn().mockResolvedValueOnce({
      ok: true, result: { stored: true, outcome: "partial", missingChecks: ["version"] },
    }).mockResolvedValue({
      ok: true, result: { stored: true, outcome: "done" },
    });
    setFlowAgentToolHandler(staged);
    const deliver = (checks: unknown[]): Reply => ({ tool: "flow.result", args: {
      outcome: "done", conclusion: "Verified the manifest version.", checks,
    } });
    script = [
      deliver([]),
      readManifest,
      { text: "The Flow result can be skipped." },
      deliver([{ id: "version", command: "Read package.json", status: "passed", outputTail: "Observed the version field." }]),
      { text: "Delivered the verified Flow result." },
    ];
    const { session } = await startTurn("Confirm the manifest version.", {
      mode: "chat",
      flow: { role: "executor", channelId: "fixture-channel", threadId: "fixture-thread", requiredChecks: ["version"] },
    });
    const result = await waitFor(session.id, () => snapshot(session.id), settled, "Flow executor settled");
    expect(result.run?.stopReason).toBe("completed");
    await expectFinalAnswer(session.id, "Delivered the verified Flow result.");
    expect(staged).toHaveBeenCalledTimes(2);
    expect(calls).toHaveLength(5);
    const prompts = JSON.stringify(calls);
    expect(prompts).toContain("Deliver the outcome and check evidence through flow.result");
    expect(prompts).toContain("Flow required checks are missing or have not passed");
  }, 60_000);

  it("defines the done-condition, continues on its own, and stops when done with evidence", async () => {
    const criterion = "The fixture reports 3 passing checks.";
    script = [
      define(criterion),
      review({ criterion, status: "pending" }),
      { text: "Defined the condition; first change made." },
      
      body => {
        const last = JSON.stringify(body.messages.filter(message => message.role === "user").at(-1));
        return /Continue the goal \(round 2 of 20\)/.test(last)
          ? goalTool({ action: "done", evidence: "Ran the fixture checks: 3 passed, 0 failed." })
          : { text: `unexpected prompt: ${last.slice(0, 200)}` };
      },
      review({ criterion: "Check summary exists", status: "passed", evidence: "The fixture printed the summary." }),
      goalTool({ action: "done", evidence: "Ran the fixture checks: 3 passed, 0 failed." }),
      review({ criterion, status: "passed", evidence: "Ran the fixture checks: 3 passed, 0 failed." }),
      goalTool({ action: "done", evidence: "Ran the fixture checks: 3 passed, 0 failed." }),
      { text: "The fixture checks all passed (3/3). I made the first change and left nothing outstanding." },
    ];
    const { session } = await startTurn("Make the fixture checks pass");
    const goal = await waitFor(session.id, () => goalOf(session.id), goal => goal?.status === "done" && summaryStatus(goal) === "written", "goal summarized");
    expect(goal).toMatchObject({
      status: "done", doneWhen: "The fixture reports 3 passing checks.",
      check: { note: "Ran the fixture checks: 3 passed, 0 failed." },
      summary: { status: "written" },
    });
    const final = await waitFor(session.id, () => snapshot(session.id), settled, "session settled");
    expect(final.run?.stopReason).toBe("completed");
    await agentRuntimeStore.hydrateSession(session.id, true);
    expect(agentRuntimeStore.listMessages(session.id).some(message => message.role === "assistant" && /fixture checks all passed/.test(message.content))).toBe(true);
    
    await new Promise(resolve => setTimeout(resolve, 1_500));
    expect(calls).toHaveLength(9);
    expect(JSON.stringify(calls)).toContain("Review this turn's acceptance criteria");
    expect(JSON.stringify(calls)).toContain("Still open:");
  }, 60_000);

  it("pauses a goal that makes no progress, and a user message steers it back", async () => {
    const criterion = "The answer is quoted from the README.";
    script = [
      define(criterion),
      ...Array.from({ length: 4 }, () => [review({ criterion, status: "pending" }), { text: "Still looking." }]).flat(),
    ];
    const { session, routes } = await startTurn("Find the answer");
    const goal = await waitFor(session.id, () => goalOf(session.id), goal => goal?.status === "paused", "goal paused");
    expect(goal).toMatchObject({ status: "paused", idleRounds: 3 });
    expect(String(goal?.reason)).toMatch(/No new progress in 3 rounds/);
    await waitFor(session.id, () => snapshot(session.id), settled, "session settled");
    await new Promise(resolve => setTimeout(resolve, 1_500));
    const pausedCalls = calls.length;

    script = [
      body => /look in the fixture README/.test(JSON.stringify(body.messages))
        ? review({ criterion, status: "passed", evidence: "README line 3 says the answer is 42." })
        : { text: "steering message missing" },
      goalTool({ action: "done", evidence: "README line 3 says the answer is 42." }),
      { text: "The answer is 42, quoted from the README. Nothing left to do." },
    ];
    const steered = await routes.request(`http://localhost/sessions/${session.id}/runs`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message: "Hint: look in the fixture README.", requestId: crypto.randomUUID(), mode: "turn" }),
    });
    expect(steered.status).toBe(202);
    const done = await waitFor(session.id, () => goalOf(session.id), goal => goal?.status === "done" && summaryStatus(goal) === "written", "goal summarized after steering");
    
    expect(done).toMatchObject({ objective: "Find the answer", rounds: 0, check: { note: "README line 3 says the answer is 42." }, summary: { status: "written" } });
    expect(calls).toHaveLength(pausedCalls + 3);
  }, 60_000);

  it("parks a blocked goal until the user resumes it", async () => {
    const criterion = "The API answers 200.";
    const reason = "The fixture needs an API key only you have.";
    script = [
      define(criterion),
      review({ criterion, status: "pending" }),
      goalTool({ action: "blocked", reason }),
      review({ criterion, status: "blocked", evidence: "The unauthenticated request returned HTTP 401.", reason }),
      goalTool({ action: "blocked", reason }),
    ];
    const { session, routes } = await startTurn("Call the private API");
    await waitFor(session.id, () => goalOf(session.id), goal => goal?.status === "blocked", "goal blocked");
    const parked = await waitFor(session.id, () => snapshot(session.id), settled, "session settled");
    expect(parked.run?.stopReason).toBe("goal_stopped");
    await new Promise(resolve => setTimeout(resolve, 1_500));
    expect(calls).toHaveLength(5);

    script = [
      review({ criterion, status: "passed", evidence: "curl returned HTTP 200 with the expected body." }),
      goalTool({ action: "done", evidence: "curl returned HTTP 200 with the expected body." }),
      { text: "The private API answered HTTP 200 with the expected body. The key was supplied; nothing left." },
    ];
    const resumed = await routes.request(`http://localhost/sessions/${session.id}/goal`, {
      method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "resume" }),
    });
    expect(resumed.status).toBe(200);
    expect(((await resumed.json()) as { goal: { status: string } }).goal.status).toBe("active");
    const done = await waitFor(session.id, () => goalOf(session.id), goal => goal?.status === "done" && summaryStatus(goal) === "written", "goal summarized after resume");
    expect(done).toMatchObject({ rounds: 0, doneWhen: "The API answers 200.", summary: { status: "written" } });
    expect(calls).toHaveLength(8);
  }, 60_000);

  it("validates goal panel requests", async () => {
    const { agentRuntimeRoutes } = await import("../agent-runtime/index.js");
    const chat = agentSessionRuntime.create({ projectId: "project-alpha", workDir: process.cwd(), profileId: "synax", prompt: "hi", sessionMetadata: { mode: "chat" } });
    await agentRuntimeStore.flushSession(chat.id);
    const patch = (id: string, body: unknown) => agentRuntimeRoutes.request(`http://localhost/sessions/${id}/goal`, {
      method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
    });
    expect((await patch(chat.id, { action: "pause" })).status).toBe(400);
    expect((await patch(chat.id, { action: "explode" })).status).toBe(400);
    const goal = agentSessionRuntime.create({ projectId: "project-alpha", workDir: process.cwd(), profileId: "synax", prompt: "Ship it", sessionMetadata: { mode: "goal" } });
    await agentRuntimeStore.flushSession(goal.id);
    const edited = await patch(goal.id, { action: "edit", doneWhen: "CI is green", maxRounds: 4 });
    expect(edited.status).toBe(200);
    expect(await goalOf(goal.id)).toMatchObject({ doneWhen: "CI is green", maxRounds: 4, status: "active" });
    expect((await patch(goal.id, { action: "pause" })).status).toBe(200);
    expect(await goalOf(goal.id)).toMatchObject({ status: "paused" });
    
    
    const remove = (id: string) => agentRuntimeRoutes.request(`http://localhost/sessions/${id}/goal`, {
      method: "DELETE",
    });
    expect((await remove(chat.id)).status).toBe(400);
    const removed = await remove(goal.id);
    expect(removed.status).toBe(200);
    expect(((await removed.json()) as { goal: unknown }).goal).toBeNull();
    expect(await goalOf(goal.id)).toBeNull();
    expect((await patch(goal.id, { action: "resume" })).status).toBe(400);
  }, 30_000);
});
