import http from "node:http";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { selectV3TestHistory } from "../../../../test-fixtures/rust-runtime.js";
import { resetAgentRuntimeFixtures } from "./agent-runtime-fixtures.js";
import { updateGlobalConfig } from "../../../infrastructure/runtime/config/config-store.js";
import { agentSessionRuntime } from "../session-runtime.js";
import { agentRuntimeStore as store } from "../session-store.js";
import { ensureSynaxAgentRegistered } from "../synax/index.js";
import { RunCoordinator } from "../run-coordinator.js";
import { answerEnginePermission } from "../session-engine-answers.js";
import type { AgentRun, AgentRuntimeMessage, PermissionDecision, ToolCallRecord } from "../contracts.js";
import { runtimeHistory } from "../sidecar/runtime-history.js";
import { skillRegistry } from "../../skills/skill-registry.js";
import { resolveBuiltinSkillsRoot } from "../../skills/paths.js";
import { DEFAULT_WORKFLOW_SKILL_ID } from "../default-workflow-skill.js";

type Scenario = "playbook-entry" | "selected" | "preview" | "invalid-preview" | "forbidden" | "execute-plan";
let scenario: Scenario;
let root: string;
let provider: http.Server;
let coordinator: RunCoordinator;
let sessionId: string;
interface ProviderMessage {
  role: string;
  content?: unknown;
  tool_call_id?: string;
  tool_calls?: Array<{ id: string; function: { name: string; arguments: string } }>;
}
let requests: Array<{ messages: ProviderMessage[]; tools: Array<{ function: { name: string } }> }>;

selectV3TestHistory();

beforeEach(async () => {
  vi.stubEnv("SYNAX_AGENT_SESSION_IN_PROCESS", "1");
  await resetAgentRuntimeFixtures();
  ensureSynaxAgentRegistered();
  root = await mkdtemp(path.join(os.tmpdir(), "synax-prompt-lifecycle-"));
  requests = [];
  scenario = "selected";
  coordinator = new RunCoordinator();
  provider = http.createServer(async (request, response) => {
    let body = "";
    for await (const chunk of request) body += chunk;
    requests.push(JSON.parse(body));
    response.writeHead(200, { "content-type": "text/event-stream" });
    const chunk = (delta: object, finish_reason: string | null = null) => response.write(`data: ${JSON.stringify({
      id: "fixture", object: "chat.completion.chunk", model: "fixture", created: 0,
      choices: [{ index: 0, delta, finish_reason }],
    })}\n\n`);
    const call = (name: string, args: unknown) => {
      chunk({ tool_calls: [{ index: 0, id: `call-${requests.length}`, type: "function", function: {
        name: name.replaceAll(".", "_"), arguments: JSON.stringify(args),
      } }] });
      chunk({}, "tool_calls");
    };
    if (scenario === "playbook-entry" && requests.length === 1) {
      call("file.read", { path: workflowPlaybook() });
    } else if (scenario === "execute-plan" && requests.length === 1) {
      call("plan.propose", { title: "Inspection", objective: "Inspect the repository", steps: [
        { id: "inspect", title: "Inspect", description: "Read source files", dependsOn: [], expectedFiles: [] },
      ], acceptanceCriteria: ["Source inspected"], assumptions: [], risks: [], humanAcceptanceCriteria: [] });
    } else if (scenario === "execute-plan" && requests.length === 2) {
      call("plan.execute", { revision: 1 });
    } else if (scenario === "execute-plan") {
      return;
    } else if (["preview", "invalid-preview", "forbidden"].includes(scenario) && requests.length === 1) {
      call("presentation.select", { mode: scenario === "forbidden" ? "text" : "inline_visualization",
        requirement: scenario === "forbidden" ? "forbidden" : "required", source: "explicit", reason: "User chose the presentation" });
    } else {
      const content = scenario === "forbidden" ? "Explanation\n```synax-visualize\n<div>forbidden</div>\n```"
        : scenario === "preview" && requests.length >= 3 ? "Preview\n```synax-visualize\n<div>Verified preview</div>\n```"
          : "Explanation only.";
      chunk({ content }); chunk({}, "stop");
    }
    response.end("data: [DONE]\n\n");
  });
  await new Promise<void>(resolve => provider.listen(0, "127.0.0.1", resolve));
  updateGlobalConfig({ defaultApiProviderId: "openai", providerConnections: {
    openai: { providerId: "openai", apiKey: "fixture", baseUrl: `http://127.0.0.1:${(provider.address() as { port: number }).port}/v1`,
      extra: { kind: "api", apiFormat: "openai", model: "fixture" } },
  } }, "prompt-lifecycle-test");
  sessionId = agentSessionRuntime.create({ projectId: "project-alpha", profileId: "synax", prompt: "Inspect",
    workDir: root, permissionTier: "unrestricted", sessionMetadata: { mode: "chat" } }).id;
});

afterEach(async () => {
  await coordinator.interrupt(sessionId, "Test cleanup");
  await coordinator.waitForIdle();
  provider.closeAllConnections();
  await new Promise<void>(resolve => provider.close(() => resolve()));
  await rm(root, { recursive: true, force: true });
  vi.restoreAllMocks(); vi.unstubAllEnvs();
});

const skillId = "synax-builtin/synax-explore";
const workflowPlaybook = () =>
  path.join(resolveBuiltinSkillsRoot(), "poteto-mode", "playbooks", "investigation.md");
/** Every skill.load the runtime issued, the default workflow skill included. */
async function allSkillCalls(runId?: string): Promise<ToolCallRecord[]> {
  const calls = await runtimeHistory.listHistoryObjects(sessionId, "list_tool_calls") as ToolCallRecord[];
  return calls.filter((call) => (!runId || call.runId === runId) &&
    (call.toolId === "skill_load" || call.toolId === "skill.load"));
}
/** Selected and configured skills only: every session loads the workflow skill once. */
async function skillCalls(runId?: string): Promise<ToolCallRecord[]> {
  return (await allSkillCalls(runId)).filter((call) => skillIdOf(call) !== DEFAULT_WORKFLOW_SKILL_ID);
}
function skillIdOf(call: ToolCallRecord): string | undefined {
  // History keeps skill.load arguments as a JSON summary, not the live input object.
  try { return (JSON.parse(call.inputSummary) as { skillId?: string }).skillId; } catch { return undefined; }
}

function expectPairedSkill(index: number, record: ToolCallRecord, id: string, excerpt: string): void {
  const messages = requests[index].messages;
  const call = messages.flatMap((message) => message.tool_calls ?? [])
    .find((item) => item.id === record.modelToolCallId);
  expect(call?.function.name).toBe("skill_load");
  expect(JSON.parse(call?.function.arguments ?? "{}")).toEqual({ skillId: id });
  const result = messages.find((message) => message.role === "tool" && message.tool_call_id === record.modelToolCallId);
  expect(JSON.stringify(result?.content)).toContain(excerpt);
}

async function waitForSkillPermission(runId: string): Promise<PermissionDecision> {
  return vi.waitFor(async () => {
    const permissions = await runtimeHistory.listHistoryObjects(sessionId, "list_permissions") as PermissionDecision[];
    const permission = permissions.find(item => item.runId === runId && item.action === "ask" && !item.resolvedAt);
    if (!permission) throw new Error("No pending skill approval was recorded.");
    return permission;
  }, { timeout: 12_000 });
}

async function runFromHistory(runId: string): Promise<AgentRun> {
  const runs = await runtimeHistory.listRunHistory(sessionId) as AgentRun[];
  const run = runs.find((item) => item.id === runId);
  if (!run) throw new Error("The run is missing from persistent history.");
  return run;
}

async function run(message: string, selected = false) {
  const accepted = await coordinator.submitAsync(sessionId, { message, ...(selected ? { references: [{ kind: "skill" as const, id: skillId }] } : {}) }, `prompt-lifecycle-${scenario}-${randomUUID()}`, "turn", { origin: "user" });
  await coordinator.waitForIdle();
  const result = await runFromHistory(accepted.run.id);
  expect(result.status, JSON.stringify(result)).toBe("completed");
  return result;
}

function runtimeReminder(index: number): string {
  const message = requests[index].messages.findLast(item =>
    item.role === "user" && JSON.stringify(item.content)?.includes("<system-reminder>"),
  );
  return JSON.stringify(message?.content ?? null);
}

async function lastAssistantMessage() {
  const messages = await runtimeHistory.listMessageHistory(sessionId) as AgentRuntimeMessage[];
  return messages.findLast(message => message.role === "assistant");
}

it("loads the bundled workflow skill before the first provider request and reuses it", async () => {
  scenario = "playbook-entry";
  const original = "Explain when retries stop. Keep the repository read-only.";
  await run(original);
  expect(requests).toHaveLength(2);
  const instructions = JSON.stringify(requests[0].messages.filter(message => message.role === "system"));
  expect(instructions.match(/## pstack playbooks/g)).toHaveLength(1);
  expect(instructions).toContain("as the default engineering workflow");
  expect(requests[0].tools.map(tool => tool.function.name)).not.toContain("pstack_record");
  expect(JSON.stringify(requests[0].messages.filter(message => message.role === "user"))).toContain(original);
  const calls = await allSkillCalls();
  expect(calls).toHaveLength(1);
  expect(calls[0].status).toBe("completed");
  expectPairedSkill(0, calls[0], DEFAULT_WORKFLOW_SKILL_ID, "# Poteto mode");
  // The receipt's installPath is the base every relative playbook path resolves from.
  const playbook = await readFile(workflowPlaybook(), "utf8");
  const playbookResult = requests[1].messages.find(message => message.role === "tool" && message.tool_call_id === "call-1");
  expect(JSON.stringify(playbookResult?.content)).toContain(playbook.trim().split("\n")[2] ?? "Investigation");
  const history = await runtimeHistory.listMessageHistory(sessionId) as AgentRuntimeMessage[];
  expect(history.filter(message => message.role === "user").map(message => message.content)).toEqual([original]);
  const followup = await run("Explain how the cache invalidates entries.");
  expect(await allSkillCalls(followup.id)).toEqual([]);
  const followupContext = JSON.stringify(requests[2].messages);
  expect(followupContext.split("# Poteto mode")).toHaveLength(2);
  expect(followupContext).toContain("playbooks/investigation.md");
});

it("drops the old built-in playbook policy and skill index when an existing session resumes", async () => {
  store.updateSessionMetadata(sessionId, {
    latestSystemPrompt: "## pstack policy",
    frozenPrefixSections: {
      skills: "Load synax-builtin/architect.",
      pstack: "Call pstack.record.",
      hpGate: { fingerprint: "legacy", apply: false },
    },
    pstack: { route: { playbook: "investigation", nextSkill: "how" } },
  });
  await run("Continue examining retry handling.");
  const instructions = JSON.stringify(requests[0].messages.filter(message => message.role === "system"));
  expect(instructions).not.toContain("## pstack policy");
  expect(instructions).not.toContain("Load synax-builtin/architect.");
  expect(instructions).toContain("## pstack playbooks");
  expect(requests[0].tools.map(tool => tool.function.name)).not.toContain("pstack_record");
  expect(await skillCalls()).toEqual([]);
});

it("sends the plain-paragraph recap instructions when an older chat resumes", async () => {
  store.updateSessionMetadata(sessionId, {
    latestSystemPrompt: "End with a structured summary.",
    systemPromptFreeze: { version: 4, signature: "previous" },
  });
  await run("目录树修复已提交，但暂存的删除改动阻止了合并。用一句话告诉我结果。");
  const system = requests[0].messages.filter(message => message.role === "system");
  expect(JSON.stringify(system)).toContain("one or two short paragraphs of plain Markdown");
  expect(JSON.stringify(system)).not.toContain("End with a structured summary.");
});

it("loads a selected skill before the first provider request with paired history and no duplicate loads", async () => {
  await run("Explain using the selected skill", true);
  const calls = await skillCalls();
  expect(calls).toHaveLength(1);
  expect(calls[0].status).toBe("completed");
  expect(requests).toHaveLength(1);
  expectPairedSkill(0, calls[0], skillId, "Investigate architecture");
  expect(JSON.stringify(requests[0].messages)).toContain("Investigate architecture");
  expect(JSON.stringify(requests[0].messages)).toContain(calls[0].modelToolCallId);
  expect(requests[0].messages.some(message => message.role === "tool")).toBe(true);
});

it("loads configured session skills even without a turn reference", async () => {
  store.updateSession(sessionId, { skillIds: [skillId] });
  await run("Use the configured skill");
  expect(await skillCalls()).toHaveLength(1);
  expect(JSON.stringify(requests[0].messages)).toContain("Investigate architecture");
});

it.each(["session", "turn"] as const)("reuses unchanged %s skills across user turns without growing skill history", async (selection) => {
  if (selection === "session") store.updateSession(sessionId, { skillIds: [skillId] });
  await run("Explain the repository", selection === "turn");
  await run("Explain the request lifecycle", selection === "turn");
  await run("Explain the error handling", selection === "turn");

  expect(await skillCalls()).toHaveLength(1);
  expect(requests).toHaveLength(3);
  const initialCopies = JSON.stringify(requests[0].messages).split("Investigate architecture").length - 1;
  expect(initialCopies).toBeGreaterThan(0);
  for (const index of [1, 2]) {
    expect(JSON.stringify(requests[index].messages).split("Investigate architecture").length - 1).toBe(initialCopies);
  }
}, 45_000);

it("loads only newly selected skills on a later turn", async () => {
  store.updateSession(sessionId, { skillIds: [skillId] });
  await run("Explain the repository");
  const added = "synax-builtin/systematic-debugging";
  store.updateSession(sessionId, { skillIds: [skillId, added] });
  const second = await run("Investigate the reported issue");
  const calls = await skillCalls(second.id);
  expect(calls).toHaveLength(1);
  expectPairedSkill(1, calls[0], added, "Debugging is hypothesis testing");
  const instructions = runtimeReminder(1);
  expect(JSON.stringify(requests[1].messages)).toContain("Investigate architecture");
  expect(instructions).not.toContain("Debugging is hypothesis testing");
  const third = await run("Continue checking the issue");
  expect(await skillCalls(third.id)).toHaveLength(0);
  const retained = JSON.stringify(requests[2].messages);
  expect(retained).toContain("Investigate architecture");
  expect(retained).toContain("Debugging is hypothesis testing");
}, 45_000);

it("reloads changed instructions once and then reuses the updated body", async () => {
  store.updateSession(sessionId, { skillIds: [skillId] });
  await run("Explain the repository");
  const loadDetail = skillRegistry.loadDetail.bind(skillRegistry);
  vi.spyOn(skillRegistry, "loadDetail").mockImplementation(input => {
    const skill = loadDetail(input);
    return input.skillId === skillId ? { ...skill, content: `${skill.content}\nUpdated skill fixture instruction.` } : skill;
  });
  const second = await run("Explain the request lifecycle");
  const third = await run("Explain the error handling");
  expect(await skillCalls()).toHaveLength(2);
  const refreshed = await skillCalls(second.id);
  expect(refreshed).toHaveLength(1);
  expectPairedSkill(1, refreshed[0], skillId, "Updated skill fixture instruction.");
  expect(runtimeReminder(1)).not.toContain("Investigate architecture");
  expect(await skillCalls(third.id)).toHaveLength(0);
  expect(JSON.stringify(requests[2].messages)).toContain("Updated skill fixture instruction.");
  for (const request of requests.slice(1))
    expect(JSON.stringify(request.messages).split("Investigate architecture").length - 1).toBe(1);
}, 45_000);

it("does not bypass tightened permissions when a successful load already exists", async () => {
  store.updateSession(sessionId, { skillIds: [skillId] });
  await run("Explain the repository");
  store.updateSession(sessionId, { permissionRules: [
    { gate: "*", pattern: "*", action: "allow" }, { gate: "skill", pattern: skillId, action: "ask" },
  ] });
  const accepted = await coordinator.submitAsync(sessionId, { message: "Explain the request lifecycle" }, "recheck-skill-permission");
  const permission = await waitForSkillPermission(accepted.run.id);
  expect(requests).toHaveLength(1);
  await answerEnginePermission({ sessionId, permissionId: permission.id, reply: "once" });
  await coordinator.waitForIdle();
  expect((await runFromHistory(accepted.run.id)).status).toBe("completed");
  expect(await skillCalls()).toHaveLength(2);
  expect(requests).toHaveLength(2);
  expect(JSON.stringify(requests[1].messages).split("Investigate architecture").length - 1).toBe(1);
  
  const third = await coordinator.submitAsync(sessionId, { message: "Explain the error handling" }, "recheck-once-grant");
  await waitForSkillPermission(third.run.id);
  expect(requests).toHaveLength(2);
}, 45_000);

it("keeps the real permission checkpoint for a runtime-requested skill load", async () => {
  store.updateSession(sessionId, { skillIds: [skillId], permissionRules: [
    { gate: "*", pattern: "*", action: "allow" }, { gate: "skill", pattern: skillId, action: "ask" },
  ] });
  const accepted = await coordinator.submitAsync(sessionId, { message: "Use the configured skill" }, "skill-permission");
  const permission = await waitForSkillPermission(accepted.run.id);
  expect(requests).toHaveLength(0);
  await answerEnginePermission({ sessionId, permissionId: permission.id, reply: "once" });
  await coordinator.waitForIdle();
  expect((await runFromHistory(accepted.run.id)).status).toBe("completed");
  const calls = await allSkillCalls();
  expect(calls).toHaveLength(1);
  expect(requests).toHaveLength(1);
  expectPairedSkill(0, calls[0], skillId, "Investigate architecture");
});

it("loads visualize automatically and repairs a required preview exactly once", async () => {
  scenario = "preview";
  const result = await run("Show an interactive preview");
  expect(requests).toHaveLength(3);
  expect((await allSkillCalls()).filter(call => skillIdOf(call) === "synax-builtin/visualize")).toHaveLength(1);
  expect(JSON.stringify(requests[1].messages)).toContain("# Inline visualizations");
  expect(JSON.stringify(requests[2].messages)).toContain("only automatic repair attempt");
  expect(result.metadata.presentation).toMatchObject({ status: "validated", repairAttempted: true });
  expect((await lastAssistantMessage())?.content).toContain("Verified preview");
});

it("reports a failed required preview after one repair without claiming success", async () => {
  scenario = "invalid-preview";
  const result = await run("Show an interactive preview");
  expect(requests).toHaveLength(3);
  expect((await lastAssistantMessage())?.content).toContain("交互预览未完成");
  expect(result.metadata.presentation).toMatchObject({ status: "failed" });
});

it("honors forbidden previews in the persisted final answer", async () => {
  scenario = "forbidden";
  await run("Do not show a preview");
  expect(requests).toHaveLength(2);
  const final = await lastAssistantMessage();
  expect(final?.content).toContain("Explanation");
  expect(final?.content).not.toContain("synax-visualize");
  expect((await allSkillCalls()).map(skillIdOf)).not.toContain("synax-builtin/visualize");
});

it("starts a saved plan in the same authorized turn without another confirmation", async () => {
  scenario = "execute-plan";
  const { run: accepted } = await coordinator.submitAsync(sessionId, {
    message: "Inspect and implement the change; execute the plan",
  }, "execute-saved-plan", "turn", { origin: "user" });
  await vi.waitFor(async () => {
    const history = await runtimeHistory.listHistoryObjects(sessionId, "list_tool_calls") as ToolCallRecord[];
    const planCalls = history.filter(call => call.runId === accepted.id && call.toolId.startsWith("plan"));
    expect(planCalls.map(({ toolId, status, error }) => ({ toolId, status, error }))).toEqual([
      { toolId: "plan_propose", status: "completed", error: null },
      { toolId: "plan_execute", status: "completed", error: null },
    ]);
    expect(requests).toHaveLength(3);
  }, { timeout: 12_000 });
  expect(store.getSession(sessionId).sessionMetadata?.plan).toMatchObject({ status: "approved", revision: 1 });
  expect(requests[1].tools.map(tool => tool.function.name)).toContain("file_write");
  expect(requests[2].tools.map(tool => tool.function.name)).toContain("file_write");
});
