import { ensureTestRuntime, clearBusinessTestData } from "../../../../test-fixtures/rust-runtime.js";
import fs from 'node:fs';
import path from 'node:path';
import { DATA_ROOT } from '../../../infrastructure/runtime/env.js';
import { resetRuntimeIdsForTests } from '../runtime-ids.js';
import { resetWithdrawnToolsForTests } from '../withdrawn-tools.js';
import { agentRuntimeStore } from '../session-store.js';
import { BUILTIN_MCP_SERVER_IDS } from '../../../infrastructure/runtime/config/builtin-mcp-servers.js';
import { updateGlobalConfig } from '../../../infrastructure/runtime/config/config-store.js';
import type { ToolCallRecord } from '../contracts.js';
import { runtimeHistory } from '../sidecar/runtime-history.js';

export async function modelToolCalls(sessionId: string): Promise<ToolCallRecord[]> {
  const calls = await runtimeHistory.listHistoryObjects(sessionId, "list_tool_calls") as ToolCallRecord[];
  return calls.filter(call => !call.modelToolCallId?.startsWith("turn_skill_"));
}

export async function resetAgentRuntimeFixtures(): Promise<void> {
  const { ensureAgentRuntimeToolsRegistered } = await import("../../../composition/agent-runtime-tools.js");
  ensureAgentRuntimeToolsRegistered();
  await ensureTestRuntime();
  await agentRuntimeStore.flush().catch(()=>{});
  await clearBusinessTestData();
  agentRuntimeStore.reset();
  resetRuntimeIdsForTests();
  
  resetWithdrawnToolsForTests();
  
  updateGlobalConfig({
    mcpServers: [...BUILTIN_MCP_SERVER_IDS].map(id => ({ id, name: id, command: '', enabled: false })),
  }, 'runtime-test-fixture');
  
  const file = path.join(DATA_ROOT, 'projects.json');
  fs.mkdirSync(DATA_ROOT, { recursive: true });
  let items: Array<{ id: string }> = [];
  try {
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    items = Array.isArray(saved) ? saved : saved.items ?? [];
  } catch {  }
  if (!items.some(project => project.id === 'project-alpha')) {
    fs.writeFileSync(file, JSON.stringify({ items: [...items, {
      id: 'project-alpha', source: { localPath: process.cwd() },
    }] }));
  }
}

export const plannerSessionInput = {
  projectId: 'project-alpha',
  profileId: 'planner',
  prompt: 'Plan a bounded implementation slice.',
};

export const explorerSessionInput = {
  projectId: 'project-alpha',
  profileId: 'explorer',
  prompt: 'Explore the codebase read-only.',
};

export const executorInput = {
  projectId: 'project-alpha',
  profileId: 'executor',
  prompt: 'Dispatch a controlled execution step.',
};


export async function admitActiveFixtureRun(sessionId: string, message = "Test") {
  const { acceptRuntimeRunAuthoritative } = await import("../run-admission.js");
  const { runtimeFacade } = await import("../sidecar/runtime-facade.js");
  const accepted = await acceptRuntimeRunAuthoritative(
    sessionId,
    { message },
    `fixture:${sessionId}`,
    "turn",
    undefined,
    "agent",
    undefined,
    { engine: false },
  );
  const { runtime } = accepted.run.metadata;
  await runtimeFacade.admitExecution({ sessionId, run: accepted.run,
    runtime: runtime as import("../run-admission.js").AcceptedRuntimeInput });
  const run = agentRuntimeStore.updateRun(accepted.run.id, { status: "running" });
  agentRuntimeStore.updateSession(sessionId, { status: "running", activeRunId: run.id });
  await agentRuntimeStore.flushSession(sessionId);
  return run;
}
