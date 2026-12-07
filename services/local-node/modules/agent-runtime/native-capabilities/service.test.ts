import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import * as z from "zod/v4";
import { asSchema } from "../../../infrastructure/llm-runtime/tool-schema.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { agentRuntimeStore as store } from "../session-store.js";
import { agentSessionRuntime } from "../session-runtime.js";
import { ToolRegistry } from "../tool-registry.js";
import { ensureSynaxAgentRegistered } from "../synax/index.js";
import { resetAgentRuntimeFixtures } from "../__tests__/agent-runtime-fixtures.js";
import { setSessionWorkspaceRoot, clearSessionWorkspaceRoot } from "../tools/workspace.js";
import { updateProjectSettings, initializeProjectSettings, getProjectSettings } from "../../../infrastructure/runtime/config/project-settings-store.js";
import { updateGlobalConfig } from "../../../infrastructure/runtime/config/config-store.js";
import { captureMcpToolManifest } from "../../../infrastructure/mcp/mcp-tool-manifest.js";
import { buildLoopToolSet } from "../loop-ai-tools.js";
import { buildLoopModelMessages, createLoopHistoryReader } from "../loop-model-messages.js";
import { codeParentId } from "../code-mode/history.js";
import { countTokens } from "../context-tokenizer.js";
import { capabilityContract, disclose, readDisclosure, reconcileDisclosure } from "./disclosure.js";
import {
  executableRouteFor,
  executableToolSet,
  resolveDeploymentCapabilities,
  resolveReachableTools,
} from "../tool-placement.js";
import { createMemoryReadTool } from "../tools/memory-read.js";
import { createMemoryWriteTool } from "../tools/memory.js";
import type { RegisteredTool } from "../contracts.js";

let registry: ToolRegistry, id: string, dir: string;
const projectId = "native-capability-test";
function tool(index: number): RegisteredTool {
  return {
    id: `mcp.fixture.read_${index}`, label: `Read ${index}`, category: "mcp", mutability: "read", resumeBehavior: "none",
    codeModeReadOnly: true,
    description: `Read fixture ${index} with a path, filter and output limit. Return the matching records.`,
    inputSchema: z.object({ path: z.string().describe("Relative path inside the workspace"), filter: z.string().optional(), limit: z.number().optional() }),
    execute: () => ({ result: { ok: true, index }, displaySummary: "Read fixture", artifacts: [] }),
  };
}
const project = () => registry.capabilities.project(id, registry.listForSession(id));
const discover = async (ids: string[]) => (await registry.execute(id, "agent.discover", { ids })).toolResult?.result as { contracts: Array<{ id: string; compose: boolean; description?: string }> };
const run = async (code: string) => (await registry.execute(id, "agent.execute", { code })).toolResult?.result as { status: string; value?: unknown; error?: string };
beforeEach(async () => {
  vi.stubEnv("SYNAX_NATIVE_CAPABILITIES", "1");
  await resetAgentRuntimeFixtures();
  ensureSynaxAgentRegistered();
  vi.stubEnv("SYNAX_NATIVE_CAPABILITIES", "1");
  registry = new ToolRegistry();
  id = agentSessionRuntime.create({ projectId, profileId: "synax", prompt: "Capability test", permissionTier: "unrestricted" }).id;
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "synax-native-capabilities-"));
  fs.writeFileSync(path.join(dir, "a.txt"), "hello");
  setSessionWorkspaceRoot(id, dir);
  updateProjectSettings(projectId, { codeMode: { enabled: true, mcpTools: [tool(0).id] } }, "test");
  registry.register(tool(0));
});
afterEach(() => { vi.unstubAllEnvs(); clearSessionWorkspaceRoot(id); fs.rmSync(dir, { recursive: true, force: true }); });

describe("native capability lifecycle", () => {
  it("does not promote a used MCP tool into the frozen tools[] set", async () => {
    await project();
    expect((await project()).tools.map((entry) => entry.id)).not.toContain(tool(0).id);
    await registry.execute(id, tool(0).id, { path: "a.txt" });
    expect((await project()).tools.map((entry) => entry.id)).not.toContain(tool(0).id);
  });
  it("keeps dotted MCP ids in the frozen directory, not in tools[]", async () => {
    
    registry.register({ ...tool(1), id: "mcp.fixture.grouped.read_1" });
    store.updateSession(id, { mcpServerIds: ["fixture"] });
    const projected = await project();
    expect(projected.tools.map((entry) => entry.id)).not.toContain("mcp.fixture.grouped.read_1");
    expect(projected.prompt).toContain("mcp.fixture.grouped.read_1");
  });
  it("does not put individual MCP schemas into tools[] even when many servers are mounted", async () => {
    const description = "Read fixture records from the workspace with a path, filter and output limit. "
      .repeat(12);
    for (let index = 1; index < 320; index += 1) registry.register({ ...tool(index), description });
    store.updateSession(id, { mcpServerIds: ["fixture"] });
    const projected = await project();
    const ids = projected.tools.map((entry) => entry.id);
    expect(ids).toContain("mcp.invoke");
    expect(ids).not.toContain(tool(0).id);
    expect(ids).not.toContain("mcp.fixture.read_319");
    expect(projected.prompt).toContain("mcp.fixture");
  });
  it("lets mcp.invoke call a mounted tool without a discovery round trip", async () => {
    store.updateSession(id, { mcpServerIds: ["fixture"] });
    const projected = await project();
    expect(projected.tools.map((entry) => entry.id)).not.toContain(tool(0).id);
    const invoked = await registry.execute(id, "mcp.invoke", { toolId: tool(0).id, args: { path: "a.txt" } });
    expect(invoked.toolResult?.result).toMatchObject({ ok: true, index: 0 });
  });
  it("freezes the directory on first projection so a later mount list does not rewrite tools[]", async () => {
    expect((await project()).tools.map((entry) => entry.id)).not.toContain(tool(0).id);
    const projected = await registry.capabilities.project(id, registry.listForSession(id), ["fixture"]);
    expect(projected.tools.map((entry) => entry.id)).not.toContain(tool(0).id);
    expect(store.getSession(id).mcpServerIds).not.toContain("fixture");
  });
  it("runs approved composition reads concurrently with bounded, ordered audit receipts", async () => {
    const batch = Promise.withResolvers<void>();
    let active = 0, peak = 0;
    registry.register({ ...tool(0), execute: async input => {
      active++; peak = Math.max(peak, active);
      if (active === 4) batch.resolve();
      await batch.promise;
      await new Promise(resolve => setTimeout(resolve, 5));
      active--;
      return { result: { path: (input.args as { path: string }).path }, displaySummary: "Read", artifacts: [] };
    } });
    store.updateSession(id, { mcpServerIds: ["fixture"] });
    await project();
    const result = await run(`return await Promise.all(Array.from({length:8},(_,i)=>tools.call("mcp.invoke",{toolId:${JSON.stringify(tool(0).id)},args:{path:String(i)}})));`);
    expect(result).toMatchObject({ status: "completed", value: Array.from({ length: 8 }, (_, i) => ({ path: String(i) })) });
    expect(peak).toBe(4);
    const receipts = store.listToolCalls(id).filter(record => codeParentId(record));
    expect(receipts).toHaveLength(8);
    expect(new Set(receipts.map(record => record.modelToolCallId)).size).toBe(8);
    expect(receipts.every(record => record.status === "completed")).toBe(true);
  });

  it("denies a program that composes a direct-only tool before any of it runs", async () => {
    const shell = vi.fn(() => ({ result: { ok: true }, displaySummary: "Shell", artifacts: [] }));
    registry.register({
      id: "bash", label: "Bash", category: "shell", mutability: "write", resumeBehavior: "none",
      description: "Run a shell command.", inputSchema: z.object({ command: z.string() }), execute: shell,
    });
    await project();
    const result = await run("await tools.call('file.write',{path:'a.txt',content:'changed'}); return await tools.call('bash',{command:'rm -rf /'});");
    expect(result).toMatchObject({ status: "denied", blocked: ["bash"] });
    expect(result.error).toContain("bash");
    expect(shell).not.toHaveBeenCalled();
    expect(store.listToolCalls(id).filter(record => codeParentId(record))).toHaveLength(0);
    expect(fs.readFileSync(path.join(dir, "a.txt"), "utf8")).toBe("hello");
  });

  it("lets a script recover from a caught read failure without poisoning later calls", async () => {
    await project();
    
    
    expect(await run(`try { await tools.call('file.read',{path:'a.txt',byteOffset:5}); } catch {} return (await tools.call('file.read',{path:'a.txt'})).content;`))
      .toMatchObject({ status: "completed", value: "hello" });
    const receipts = store.listToolCalls(id).filter(record => codeParentId(record));
    expect(receipts.map(record => record.status)).toEqual(["failed", "completed"]);
  });

  it("returns a missing read as a negative result that does not poison later calls", async () => {
    await project();
    expect(await run(`const miss = await tools.call('file.read',{path:'missing.txt'}); return [miss.status, (await tools.call('file.read',{path:'a.txt'})).content];`))
      .toMatchObject({ status: "completed", value: ["not_found", "hello"] });
    const receipts = store.listToolCalls(id).filter(record => codeParentId(record));
    expect(receipts.every(record => record.status === "completed")).toBe(true);
  });

  it("preserves read/write/read dependencies even when submitted with Promise.all", async () => {
    await project();
    const result = await run(`const results = await Promise.all([
      tools.call('file.read',{path:'a.txt'}),
      tools.call('file.write',{path:'a.txt',content:'updated'}),
      tools.call('file.read',{path:'a.txt'})
    ]); return [results[0].content,results[2].content];`);
    expect(result).toMatchObject({ status: "completed", value: ["hello", "updated"] });
    expect(fs.readFileSync(path.join(dir, "a.txt"), "utf8")).toBe("updated");
  });


  it('exposes webSearch as a resident core tool without discovery', async () => {
    const first = await project();
    expect(first.tools.some(tool => tool.id === 'webSearch')).toBe(true);
    expect(first.prompt).toContain("Frozen MCP directory");
    expect(first.prompt).not.toContain("webSearch");
    expect(() => registry.capabilities.assertContract(id, 'webSearch')).not.toThrow();
    expect(store.listToolCalls(id).some(call => call.toolId === 'agent.discover')).toBe(false);
  });

  it('exposes the closeout control as a resident core tool without discovery', async () => {
    const first = await project();
    expect(first.tools.some(tool => tool.id === 'closeout.report')).toBe(true);
    expect(first.prompt).toContain("Frozen MCP directory");
    expect(first.prompt).not.toContain("closeout.report");
    expect(() => registry.capabilities.assertContract(id, 'closeout.report')).not.toThrow();
  });

  it('keeps file.edit resident so a small edit needs no discovery', async () => {
    const first = await project();
    expect(first.tools.some(tool => tool.id === 'file.edit')).toBe(true);
    expect(first.prompt).toContain("Frozen MCP directory");
    expect(first.prompt).not.toContain("file.edit");
    expect(() => registry.capabilities.assertContract(id, 'file.edit')).not.toThrow();
  });

  it('keeps both project-memory tools resident instead of behind discovery', async () => {
    registry.register(createMemoryReadTool({ search: () => [] }));
    registry.register(createMemoryWriteTool({
      write: () => ({ status: 'created', record: { id: 'mem_1', title: 'Fixture fact' } }),
    }));
    const first = await project();
    const ids = first.tools.map(tool => tool.id);
    expect(ids).toEqual(expect.arrayContaining(['memory.read', 'memory.write']));
    const executable = executableToolSet(resolveDeploymentCapabilities());
    expect(executableRouteFor('memory.read', executable)).toBe('rpc');
    expect(executableRouteFor('memory.write', executable)).toBe('rpc');
    expect(first.prompt).toContain("Frozen MCP directory");
    expect(first.prompt).not.toContain("memory.read");
    expect(first.prompt).not.toContain("memory.write");
    expect(() => registry.capabilities.assertContract(id, 'memory.read')).not.toThrow();
    expect(() => registry.capabilities.assertContract(id, 'memory.write')).not.toThrow();
    expect(store.listToolCalls(id).some(call => call.toolId === 'agent.discover')).toBe(false);
  });

  it('keeps session.read resident so a conversation the user named needs no discovery', async () => {
    const first = await project();
    expect(first.tools.some(tool => tool.id === 'session.read')).toBe(true);
    expect(first.prompt).toContain("Frozen MCP directory");
    expect(first.prompt).not.toContain("session.read");
    expect(() => registry.capabilities.assertContract(id, 'session.read')).not.toThrow();
    expect(store.listToolCalls(id).some(call => call.toolId === 'agent.discover')).toBe(false);
  });

  it('refuses a discovered contract that is not composable', async () => {
    const writer = { ...tool(2), mutability: 'write' as const, codeModeReadOnly: false };
    registry.register(writer);
    await discover([writer.id]);
    expect(() => registry.capabilities.assertContract(id, writer.id)).toThrow();
  });

  it('gives a flow member the ordinary tool set and discovery, since its tools are open', async () => {
    
    store.updateSessionMetadata(id, { flow: { role: 'member', channelId: 'ch1', agentId: 'che', tools: ['flow.post'] } });
    const projection = await project();
    expect(projection.tools.map(tool => tool.id)).toEqual(expect.arrayContaining(['file.read', 'file.edit', 'webSearch']));
    expect(projection.tools.some(tool => tool.id === 'agent.discover')).toBe(true);
    expect(projection.tools.some(tool => tool.id === 'flow.result')).toBe(false);
  });

  it('keeps flow.result out of an execution session now that delivery is gone', async () => {
    const executorId = agentSessionRuntime.create({
      projectId, profileId: "synax", prompt: "flow executor", permissionTier: "unrestricted",
    }).id;
    store.updateSessionMetadata(executorId, { flow: { role: 'executor', channelId: 'ch1', agentId: 'che', threadId: 't1' } });
    setSessionWorkspaceRoot(executorId, dir);
    const projection = await registry.capabilities.project(executorId, registry.listForSession(executorId));
    expect(projection.tools.some(tool => tool.id === 'flow.result')).toBe(false);
    expect(projection.tools.some(tool => tool.id === 'flow.post')).toBe(false);
  });


  it.each([1200, 9000])("delivers five complete file reads (%i chars each) and recovers exact evidence without replay", async (size) => {
    const paths = Array.from({ length: 5 }, (_, i) => `source-${i}.ts`);
    const contents = paths.map((_, i) => `export const item${i} = '${"中😀\\\"".repeat(size).slice(0, size)}';\n// tail-${i}`);
    paths.forEach((name, i) => fs.writeFileSync(path.join(dir, name), contents[i]));
    const projection = await project();
    expect(projection.tools.some(t => t.id === "code.result")).toBe(true);
    store.appendMessage({ id: "delivery-request", sessionId: id, runId: null, stepId: null, role: "user", content: "Read five files", metadata: { source: "turn_request" }, createdAt: "2026-01-01" });
    store.appendRun({ id: "delivery-run", sessionId: id, triggerMessageId: "delivery-request", status: "completed", startedAt: "2026-01-01", completedAt: null, currentStep: 0, stopReason: null, model: null, metadata: {} });
    store.appendRunStep({ id: "delivery-step", sessionId: id, runId: "delivery-run", index: 0, status: "completed", model: null, startedAt: "2026-01-01", completedAt: "2026-01-01", finishReason: "tool-calls", metadata: {} });
    const executed = await registry.execute(id, "agent.execute", {
      code: `return await Promise.all(${JSON.stringify(paths)}.map(async path => ({path,result:await tools.call('file.read',{path})})));`,
    }, { runId: "delivery-run", stepId: "delivery-step", modelToolCallId: "delivery-call" });
    expect(executed.record.status).toBe("completed");
    const raw = executed.toolResult?.result as { value: Array<{ result: { content: string } }> };
    expect(raw.value.map(row => row.result.content)).toEqual(contents);
    store.appendRunPart({ id: "delivery-part", sessionId: id, runId: "delivery-run", stepId: "delivery-step", kind: "tool_call", sequence: 0, content: "execute", toolCallId: executed.record.id, metadata: {}, createdAt: "2026-01-01" });
    const messages = JSON.stringify(buildLoopModelMessages(store, id, buildLoopToolSet(projection.tools)));
    expect(messages).not.toContain("nestedCalls");
    expect(messages).not.toContain("Tool text truncated");
    if (size === 9000) {
      expect(messages).toContain('"delivery":"stored"');
      expect(messages).toContain(executed.record.id);
      expect(messages).not.toContain("tail-4");
    } else {
      expect(messages).toContain("tail-4");
      expect(messages).not.toContain('"delivery":"stored"');
    }
    
    fs.writeFileSync(path.join(dir, paths[4]), "changed after execution");
    let recovered = "", offset: number | null = 0;
    while (offset !== null) {
      const page = await registry.execute(id, "code.result", { executionId: executed.record.id, path: ["4", "result", "content"], offset });
      expect(page.record.status).toBe("completed");
      const result = page.toolResult?.result as { content: string; nextOffset: number | null };
      recovered += result.content;
      offset = result.nextOffset;
    }
    expect(recovered).toBe(contents[4]);
    const tail = await registry.execute(id, "code.result", { executionId: executed.record.id, path: ["4", "result", "content"], offset: Math.max(0, contents[4].length - 2000) }, { runId: "delivery-run", stepId: "delivery-step", modelToolCallId: "tail-call" });
    store.appendRunPart({ id: "tail-part", sessionId: id, runId: "delivery-run", stepId: "delivery-step", kind: "tool_call", sequence: 1, content: "read saved tail", toolCallId: tail.record.id, metadata: {}, createdAt: "2026-01-01" });
    store.updateRunStep("delivery-step", { metadata: { contextProjectionVersion: 2, toolContextReceipts: { [tail.record.id]: { version: 1, outputType: "text", text: "STALE-TRUNCATED-RECEIPT" } } } });
    const withPage = JSON.stringify(buildLoopModelMessages(store, id, buildLoopToolSet(projection.tools)));
    expect(withPage).toContain("tail-4");
    expect(withPage).toContain('"nextOffset":null');
    expect(withPage).not.toContain("STALE-TRUNCATED-RECEIPT");
    expect(store.listToolCalls(id).filter(t => t.toolId === "file.read")).toHaveLength(5);
    
    expect(await run(`return (await tools.call('code.result',{executionId:${JSON.stringify(executed.record.id)},path:['4','path']})).content;`))
      .toMatchObject({ status: "completed", value: paths[4] });
  });

  it("scopes saved returns to their session and rejects missing paths and non-Code-Mode records", async () => {
    await project();
    const execution = await registry.execute(id, "agent.execute", { code: 'return {items:[{text:"saved"}]};' });
    const executionId = execution.record.id;
    for (const args of [{ executionId, path: ["items", "9"] }, { executionId, path: ["toString"] }, { executionId, offset: 9999 }, { executionId: "missing" }]) {
      expect((await registry.execute(id, "code.result", args)).record.status).toBe("failed");
    }
    const direct = await registry.execute(id, "file.read", { path: "a.txt" });
    expect((await registry.execute(id, "code.result", { executionId: direct.record.id })).record.status).toBe("failed");
    const other = agentSessionRuntime.create({ projectId, profileId: "synax", prompt: "Other", permissionTier: "unrestricted" }).id;
    expect((await registry.execute(other, "code.result", { executionId })).record.status).toBe("failed");
  });

  it("bounds an oversize code.result page to the published budget", async () => {
    await project();
    const execution = await registry.execute(id, "agent.execute", { code: 'return "y".repeat(5000);' });
    expect(execution.record.status).toBe("completed");
    const page = await registry.execute(id, "code.result", { executionId: execution.record.id, limit: 3000 });
    expect(page.record.status).toBe("completed");
    expect(page.toolResult?.result).toMatchObject({
      content: "y".repeat(2000), effectiveLimit: 2000, nextOffset: 2000, totalChars: 5000,
    });
  });

  it("does not replay a write when retrieving a large return", async () => {
    await project();
    const execution = await registry.execute(id, "agent.execute", { code: 'await tools.call("file.write",{path:"once.txt",content:"first"}); return "x".repeat(40000);' });
    expect(execution.record.status).toBe("completed");
    fs.writeFileSync(path.join(dir, "once.txt"), "second");
    expect((await registry.execute(id, "code.result", { executionId: execution.record.id })).record.status).toBe("completed");
    expect(fs.readFileSync(path.join(dir, "once.txt"), "utf8")).toBe("second");
    expect(store.listToolCalls(id).filter(t => t.toolId === "file.write")).toHaveLength(1);
  });

  it("resolves the model's short tool name inside Code Mode", async () => {
    await project();
    const execution = await registry.execute(id, "agent.execute", {
      code: 'await tools.call("write",{path:"alias.txt",content:"from alias"}); return "ok";',
    });
    expect(execution.toolResult?.result).toMatchObject({ status: "completed", value: "ok" });
    expect(fs.readFileSync(path.join(dir, "alias.txt"), "utf8")).toBe("from alias");
    expect(store.listToolCalls(id).some(call => call.toolId === "file.write")).toBe(true);
  });

  it("processes dependent reads in a program and exposes only the selected return value to the model", async () => {
    fs.writeFileSync(path.join(dir, "index.json"), JSON.stringify({ path: "rows.json", internal: "index-audit-only" }));
    fs.writeFileSync(path.join(dir, "rows.json"), JSON.stringify([
      { id: "a", amount: 3, internal: "row-audit-only" },
      { id: "b", amount: 8, internal: "row-audit-only" },
    ]));
    const projection = await project();
    store.appendMessage({ id: "program-request", sessionId: id, runId: null, stepId: null, role: "user", content: "Compute selected total", metadata: { source: "turn_request" }, createdAt: "2026-01-01" });
    store.appendRun({ id: "program-run", sessionId: id, triggerMessageId: "program-request", status: "running", startedAt: "2026-01-01", completedAt: null, currentStep: 0, stopReason: null, model: null, metadata: {} });
    store.appendRunStep({ id: "program-step", sessionId: id, runId: "program-run", index: 0, status: "completed", model: null, startedAt: "2026-01-01", completedAt: "2026-01-01", finishReason: "tool-calls", metadata: {} });
    const executed = await registry.execute(id, "agent.execute", { code: `
      const index = JSON.parse((await tools.call("file.read", {path:"index.json"})).content);
      const rows = JSON.parse((await tools.call("file.read", {path:index.path})).content);
      console.log(index, rows);
      return {total: rows.filter(row => row.amount > 5).reduce((sum, row) => sum + row.amount, 0)};
    ` }, { runId: "program-run", stepId: "program-step", modelToolCallId: "program-call" });
    const result = executed.toolResult?.result;
    expect(result).toMatchObject({ status: "completed", value: { total: 8 } });
    const audit = store.listToolCalls(id);
    expect(audit.filter(record => codeParentId(record))).toHaveLength(2);
    expect(JSON.stringify(audit)).toContain("row-audit-only");
    expect(JSON.stringify(audit)).toContain("index-audit-only");
    expect(createLoopHistoryReader(store, id).listToolCalls().map(record => record.toolId)).toEqual(["agent.execute"]);
    store.appendRunPart({ id: "program-part", sessionId: id, runId: "program-run", stepId: "program-step", kind: "tool_call", sequence: 0, content: "execute program", toolCallId: executed.record.id, metadata: {}, createdAt: "2026-01-01" });
    store.updateRunStep("program-step", { metadata: { contextProjectionVersion: 2, toolContextReceipts: { [executed.record.id]: { version: 1, outputType: "text", text: "index-audit-only row-audit-only" } } } });
    const messages = JSON.stringify(buildLoopModelMessages(store, id, buildLoopToolSet(projection.tools)));
    expect(messages).toContain('"total":8');
    expect(messages).not.toContain("row-audit-only");
    expect(messages).not.toContain("index-audit-only");
    expect(messages).not.toContain("nestedCalls");
  });

  it("loads exact IDs even when query, group and cursor are stale", async () => {
    const result = (await registry.execute(id, "agent.discover", {
      ids: [tool(0).id], query: "unrelated", group: "read", cursor: 100,
    })).toolResult?.result as { contracts: Array<{ id: string }>; missing: string[] };
    expect(result.contracts.map((item) => item.id)).toEqual([tool(0).id]);
    expect(result.missing).toEqual([]);
    expect((await project()).tools.map((item) => item.id)).not.toContain(tool(0).id);
  });

  it("browses summaries without mounting tools and reports loaded state", async () => {
    const browse = async () => (await registry.execute(id, "agent.discover", {
      mode: "list", group: "mcp.fixture", ids: [],
    })).toolResult?.result as { results: Array<{ id: string; loaded: boolean }>; contracts: unknown[] };
    const before = await project();
    expect(await browse()).toMatchObject({ results: [{ id: tool(0).id, loaded: before.prompt.includes(tool(0).id) }], contracts: [] });
    expect(before.tools.map((item) => item.id)).not.toContain(tool(0).id);
    await discover([tool(0).id]);
    const after = await project();
    expect(after.tools.map((item) => item.id)).not.toContain(tool(0).id);
    expect(after.prompt).toBe(before.prompt);
  });

  it("finds out-of-order keywords and returns useful groups for empty results", async () => {
    const result = (await registry.execute(id, "agent.discover", { query: "records fixture", group: "mcp" })).toolResult?.result as { contracts: Array<{ id: string }> };
    expect(result.contracts.map((item) => item.id)).toContain(tool(0).id);
    const missing = (await registry.execute(id, "agent.discover", { query: "zzzzunknown" })).toolResult?.result as { groups: Array<{ group: string }>; nextAction: string };
    expect(missing.groups).toEqual(expect.arrayContaining([expect.objectContaining({ group: "mcp.fixture" })]));
    expect(missing.nextAction).toContain("No callable match");
  });

  it("advertises MCP purposes and uses full dotted server IDs", async () => {
    const dotted = { ...tool(1), id: "mcp.docs.internal.read", discoveryGroup: "mcp.docs.internal", label: "Search product manuals" };
    registry.register(dotted);
    expect((await project()).prompt).toContain("Search product manuals");
    const result = (await registry.execute(id, "agent.discover", { group: "mcp.docs.internal" })).toolResult?.result as { contracts: Array<{ id: string; group: string }> };
    expect(result.contracts).toEqual([expect.objectContaining({ id: dotted.id, group: "mcp.docs.internal" })]);
  });

  it("finds tools on an unmounted MCP server by purpose and keeps them non-callable", async () => {
    const docs = {
      id: "docs",
      name: "Docs",
      command: "noop",
      cwd: dir,
      enabled: true,
    };
    updateGlobalConfig({ mcpServers: [docs] }, "test");
    try {
      captureMcpToolManifest(
        docs,
        [
          {
            name: "search_manuals",
            description: "Search product manuals and internal documents.",
          },
        ],
        "live",
      );

      const result = (await registry.execute(id, "agent.discover", {
        query: "product manuals",
      })).toolResult?.result as {
        unmounted?: Array<{
          id: string;
          server: string;
          callable: boolean;
          mountHint: string;
        }>;
        contracts: Array<{ id: string }>;
      };

      expect(result.unmounted).toEqual([
        expect.objectContaining({
          id: "mcp.docs.search_manuals",
          server: "docs",
          callable: false,
          mountHint: "Not callable until mcp.enable docs.",
        }),
      ]);
      expect(result.contracts.map((item) => item.id)).not.toContain("mcp.docs.search_manuals");
      expect((await project()).tools.map((item) => item.id)).not.toContain(
        "mcp.docs.search_manuals",
      );
    } finally {
      updateGlobalConfig({ mcpServers: [] }, "test");
    }
  });

  it("suggests unmounted MCP servers to a read-only session", async () => {
    const docs = {
      id: "docs",
      name: "Docs",
      command: "noop",
      cwd: dir,
      enabled: true,
    };
    const readOnly = agentSessionRuntime.create({
      projectId,
      profileId: "synax",
      prompt: "Read only capability test",
      permissionTier: "unrestricted",
      permissionOverrides: { write: "deny" },
    });
    setSessionWorkspaceRoot(readOnly.id, dir);
    updateGlobalConfig({ mcpServers: [docs] }, "test");
    try {
      captureMcpToolManifest(
        docs,
        [
          {
            name: "search_manuals",
            description: "Search product manuals and internal documents.",
          },
        ],
        "live",
      );

      const result = (await registry.execute(readOnly.id, "agent.discover", {
        query: "product manuals",
      })).toolResult?.result as { unmounted?: Array<{ id: string; callable?: boolean }> };

      
      
      expect(result.unmounted?.map((row) => row.id)).toContain(
        "mcp.docs.search_manuals",
      );
      expect(result.unmounted?.[0]?.callable).toBe(false);
    } finally {
      updateGlobalConfig({ mcpServers: [] }, "test");
      clearSessionWorkspaceRoot(readOnly.id);
    }
  });

  it("initializes only new projects and preserves existing composition policy", () => {
    const fresh = initializeProjectSettings("native-new-project");
    expect(fresh.schemaVersion).toBe(4);
    expect(fresh.codeMode).toEqual({ mcpTools: [] });
    updateProjectSettings("native-existing-project", { codeMode: { enabled: false, mcpTools: ["mcp.docs.read"] } }, "test");
    expect(initializeProjectSettings("native-existing-project").codeMode).toEqual({ mcpTools: ["mcp.docs.read"] });
    expect(getProjectSettings("native-old-unconfigured").codeMode?.enabled).toBeUndefined();
    vi.stubEnv("SYNAX_NATIVE_CAPABILITIES", "0");
    expect(initializeProjectSettings("native-legacy-new-project").codeMode?.enabled).toBeUndefined();
  });
  it("keeps common reads and native execution available without discovery", async () => {
    const ids = (await project()).tools.map((item) => item.id);
    expect(ids).toContain("file.read");
    expect(ids).toContain("agent.discover");
    expect(ids).toContain("agent.execute");
    expect(ids).not.toContain("code.run");
    expect(ids).not.toContain("code.tools");
    expect(ids).toContain("file.write");
    const result = await run('const result = await tools.call("file.read", {path:"a.txt"}); return { read: Boolean(result) };');
    expect(result.status).toBe("completed");
    expect(result.value).toEqual({ read: true });
  });

  it("declares a flow member's own controls in the turn that woke it", async () => {
    registry.register({
      id: "flow.post", label: "群里发言", description: "Post one message to the room.",
      category: "task", mutability: "read", resumeBehavior: "none",
      inputSchema: z.object({ text: z.string() }),
      execute: () => ({ result: { posted: true }, displaySummary: "posted", artifacts: [] }),
    });
    registry.register({ ...tool(2), id: "flow.result" });
    registry.register({
      id: "closeout.report", label: "Close out the session", description: "Record how the run ended.",
      category: "task", mutability: "task", resumeBehavior: "auto",
      inputSchema: z.object({ recap: z.string() }),
      execute: () => ({ result: { ok: true }, displaySummary: "closed", artifacts: [] }),
    });
    
    const ordinary = (await project()).tools.map((entry) => entry.id);
    expect(ordinary).not.toContain("flow.post");
    expect(ordinary).toContain("closeout.report");
    const memberId = agentSessionRuntime.create({
      projectId, profileId: "synax", prompt: "flow member", permissionTier: "unrestricted",
    }).id;
    store.updateSession(memberId, { sessionMetadata: { flow: { role: "member", channelId: "ch1", agentId: "a1" } } });
    setSessionWorkspaceRoot(memberId, dir);
    const member = (await registry.capabilities.project(memberId, registry.listForSession(memberId))).tools.map((entry) => entry.id);
    
    
    expect(member).toContain("flow.post");
    expect(member).not.toContain("flow.result");
    
    expect(member).not.toContain("closeout.report");
    const executorId = agentSessionRuntime.create({
      projectId, profileId: "synax", prompt: "flow executor", permissionTier: "unrestricted",
    }).id;
    store.updateSession(executorId, { sessionMetadata: { flow: { role: "executor", channelId: "ch1" } } });
    setSessionWorkspaceRoot(executorId, dir);
    const executor = (await registry.capabilities.project(executorId, registry.listForSession(executorId))).tools.map((entry) => entry.id);
    expect(executor).not.toContain("flow.result");
    expect(executor).not.toContain("flow.post");
    expect(executor).not.toContain("closeout.report");
  });

  it("exposes the super graph tools without a discovery round trip", async () => {
    for (const superToolId of ["super.plan", "super.message", "super.close", "super.clear"])
      registry.register({
        id: superToolId,
        label: superToolId,
        description: `${superToolId} fixture`,
        category: "task",
        mutability: "task",
        resumeBehavior: "auto",
        inputSchema: z.object({}),
        execute: () => ({
          result: { ok: true },
          displaySummary: superToolId,
          artifacts: [],
        }),
      });
    store.updateSessionMetadata(id, { mode: "super" });

    const ids = (await project()).tools.map((item) => item.id);

    expect(ids).toEqual(
      expect.arrayContaining(["super.plan", "super.message", "super.close", "super.clear"]),
    );
    const executable = executableToolSet(resolveDeploymentCapabilities());
    for (const superToolId of ["super.plan", "super.message", "super.close", "super.clear"]) {
      expect(executableRouteFor(superToolId, executable), superToolId).toBe("rpc");
      expect(resolveReachableTools("local", resolveDeploymentCapabilities("local"), [superToolId]), superToolId).toEqual([superToolId]);
    }
  });

  it("advertises only tools the current submit can declare", async () => {
    registry.register({
      ...tool(1),
      id: "fixture.undeclarable",
      label: "Undeclarable fixture",
      description: "Undeclarable fixture for the capability surface.",
    });
    const projection = await project();
    const ids = projection.tools.map((item) => item.id);
    const executable = executableToolSet(resolveDeploymentCapabilities());
    for (const toolId of ids) expect(executableRouteFor(toolId, executable), toolId).not.toBeNull();
    
    expect(ids).not.toContain("tools.invalid");
    expect(ids).not.toContain("fixture.undeclarable");
    expect(projection.prompt).toContain("Frozen MCP directory");
    expect(projection.prompt).not.toContain("fixture.undeclarable");
    const found = (await registry.execute(id, "agent.discover", { ids: ["fixture.undeclarable"] })).toolResult?.result as {
      contracts: Array<{ id: string }>; missing: string[]; total: number;
    };
    expect(found.contracts).toEqual([]);
    expect(found.missing).toEqual(["fixture.undeclarable"]);
    expect(found.total).toBe(0);
  });

  it("returns the declarable subset with no prompt when agent.discover is not declarable", async () => {
    vi.stubEnv("SYNAX_DEPLOYMENT", "cloud");
    vi.stubEnv("SYNAX_TOOL_HOST_GATEWAY_URL", "");
    
    vi.stubEnv("SYNAX_TOOL_HOST_GATEWAY_TOOLS", JSON.stringify(["agent.discover", "super.plan"]));
    const projection = await project();
    const ids = projection.tools.map((item) => item.id);
    expect(projection.prompt).toBe("");
    expect(ids).not.toContain("agent.discover");
    expect(ids).not.toContain("agent.execute");
    expect(ids).not.toContain("super.plan");
    
    
    expect(ids).toContain(tool(0).id);
    expect(ids).toContain("file.read");
  });

  it("composes file writes through the existing registry and mutation tracker", async () => {
    const result = await run('return await tools.call("file.write", {path:"generated.txt", content:"generated by the loop"});');
    expect(result.status).toBe("completed");
    expect(fs.readFileSync(path.join(dir, "generated.txt"), "utf8")).toBe("generated by the loop");
  });

  it("composes MCP tools through mcp.invoke without adding them to tools[]", async () => {
    store.updateSession(id, { mcpServerIds: ["fixture"] });
    await project();
    expect((await run(`return await tools.call(${JSON.stringify(tool(0).id)}, {path:"a"})`)).status).toBe("denied");
    expect((await run(`return await tools.call("mcp.invoke", {toolId:${JSON.stringify(tool(0).id)}, args:{path:"a"}})`)).status).toBe("completed");
    expect((await project()).tools.map((item) => item.id)).not.toContain(tool(0).id);
    expect((await project()).tools.map((item) => item.id)).toContain("mcp.invoke");
  });

  it("reuses an idempotent disclosure without rewriting session metadata", async () => {
    await discover([tool(0).id]);
    const first = await project();
    const visibility = () => {
      const metadata = store.getSession(id).sessionMetadata;
      return JSON.stringify([metadata?.capabilityDisclosure, metadata?.advertisedCapabilities]);
    };
    const before = visibility();
    await discover([tool(0).id]);
    const after = visibility();
    const second = await project();

    expect(after).toBe(before);
    expect(second.tools.map((item) => item.id)).toEqual(first.tools.map((item) => item.id));
    expect(second.prompt).toBe(first.prompt);
  });

  it("rehydrates the frozen gateway set after restart without reintroducing MCP schemas", async () => {
    store.updateSession(id, { mcpServerIds: ["fixture"] });
    await project();
    registry = new ToolRegistry();
    registry.register(tool(0));
    expect((await project()).tools.map((item) => item.id)).not.toContain(tool(0).id);
    expect((await project()).tools.map((item) => item.id)).toContain("mcp.invoke");
    expect((await run(`return await tools.call("mcp.invoke", {toolId:${JSON.stringify(tool(0).id)}, args:{path:"a"}})`)).status).toBe("completed");
  });

  it("refreshes changed schemas on the next projection and checks grants again at execution", async () => {
    store.updateSession(id, { mcpServerIds: ["fixture"] });
    await project();
    registry.register({ ...tool(0), inputSchema: z.object({ changed: z.boolean() }) });
    expect((await run(`return await tools.call("mcp.invoke", {toolId:${JSON.stringify(tool(0).id)}, args:{path:"a"}})`)).status).toBe("failed");
    expect((await project()).tools.find((item) => item.id === tool(0).id)).toBeUndefined();
    expect((await run(`return await tools.call("mcp.invoke", {toolId:${JSON.stringify(tool(0).id)}, args:{changed:true}})`)).status).toBe("completed");
    updateProjectSettings(projectId, { codeMode: { mcpTools: [] } }, "test");
    expect((await run(`return await tools.call(${JSON.stringify(tool(0).id)}, {changed:true})`)).status).toBe("denied");
    expect((await run(`return await tools.call("mcp.invoke", {toolId:${JSON.stringify(tool(0).id)}, args:{changed:true}})`)).status).toBe("denied");
  });

  it("only asks for a program once two tool calls are involved", async () => {
    const projected = await project();
    expect(projected.prompt).toContain("at least two tool calls");
    expect(projected.prompt).toContain("a single tool call belongs to that tool directly");
    expect(projected.tools.find((item) => item.id === "agent.execute")?.description).toContain("at least two tool calls");
    
    expect((await run('return await tools.call("file.read",{path:"a.txt"})')).status).toBe("completed");
  });

  it("keeps native execution available with deprecated composition flags", async () => {
    updateProjectSettings(projectId, { codeMode: { enabled: false } }, "test");
    const projected = await project();
    expect(projected.tools.map((item) => item.id)).toContain("agent.discover");
    expect(projected.tools.map((item) => item.id)).toContain("agent.execute");
    expect(projected.prompt).toContain("Use agent.execute");
    await discover(["file.write"]);
    expect((await project()).tools.map((item) => item.id)).toContain("file.write");
    expect((await discover(["file.write"])).contracts[0].compose).toBe(true);
    vi.stubEnv("SYNAX_NATIVE_CAPABILITIES", "0");
    expect((await project()).prompt).toContain("Use agent.execute");
    expect((await project()).tools.map((item) => item.id)).toContain("file.write");
  });

  it("ignores deprecated environment flags and excludes external backends", async () => {
    vi.stubEnv("SYNAX_CODE_MODE", "0");
    expect((await project()).tools.map((item) => item.id)).toContain("agent.execute");
    store.updateSessionMetadata(id, { backend: { id: "acp" } });
    expect((await project()).tools.map((item) => item.id)).not.toContain("agent.discover");
    expect((await project()).tools.map((item) => item.id)).not.toContain("agent.execute");
    expect((await project()).prompt).toBe("");
  });

  it("rejects inherited disclosure state for a different session", async () => {
    await discover([tool(0).id]);
    const state = store.getSession(id).sessionMetadata?.capabilityDisclosure;
    expect(readDisclosure(state, "different-child").entries).toEqual([]);
  });

  it("honors limit as the page size instead of rejecting the call", async () => {
    for (let index = 1; index < 10; index++) registry.register(tool(index));
    const page = async (limit: number, cursor = 0) => (await registry.execute(id, "agent.discover", {
      mode: "list", group: "mcp.fixture", limit, cursor,
    })).toolResult?.result as { results: Array<{ id: string }>; total: number; nextCursor: number | null };
    const first = await page(3);
    expect(first.results).toHaveLength(3);
    expect(first.total).toBe(10);
    expect(first.nextCursor).toBe(3);
    const second = await page(3, first.nextCursor ?? 0);
    expect(second.results).toHaveLength(3);
    expect(second.results.map((item) => item.id)).not.toEqual(first.results.map((item) => item.id));
    
    const loaded = (await registry.execute(id, "agent.discover", { ids: [tool(0).id, tool(1).id], limit: 1 })).toolResult?.result as { results: Array<{ id: string }> };
    expect(loaded.results.map((item) => item.id)).toEqual([tool(0).id, tool(1).id]);
    
    const searched = (await registry.execute(id, "agent.discover", { query: "media read image asset", limit: 10 })).toolResult?.result as { results: Array<{ id: string }>; total: number; nextCursor: number | null };
    expect(searched.results).toHaveLength(Math.min(searched.total, 10));
    expect(searched.nextCursor).toBe(searched.total > 10 ? 10 : null);
  });

  it("pages through the full directory without a matching search term", async () => {
    for (let index = 1; index < 10; index++) registry.register(tool(index));
    const found: string[] = [];
    let cursor: number | null = 0;
    while (cursor !== null) {
      const result = (await registry.execute(id, "agent.discover", { group: "mcp.fixture", cursor })).toolResult?.result as { contracts: Array<{ id: string }>; nextCursor: number | null };
      found.push(...result.contracts.map((item) => item.id));
      cursor = result.nextCursor;
    }
    expect(new Set(found).size).toBe(10);
  });

  it("retains every discovered tool beyond the former count and token budgets", () => {
    const all = new Map(Array.from({ length: 30 }, (_, index) => {
      const contract = capabilityContract(tool(index), true);
      return [contract.id, { ...contract, tokens: 9000 }] as const;
    }));
    let state = readDisclosure(null, id);
    for (const contract of all.values()) state = disclose(state, [contract], all);
    state = readDisclosure(JSON.parse(JSON.stringify(state)), id);
    expect(new Set(state.entries.map((entry) => entry.id))).toEqual(new Set(all.keys()));
    expect(reconcileDisclosure(state, all)).toEqual(state);
  });

  it("keeps the frozen tools[] stable after rebuilding the registry", async () => {
    for (let index = 1; index < 20; index++) registry.register(tool(index));
    const first = await project();
    const ids = first.tools.map((item) => item.id);
    expect(ids).toContain("mcp.invoke");
    for (let index = 0; index < 20; index++) expect(ids).not.toContain(tool(index).id);
    registry = new ToolRegistry();
    for (let index = 0; index < 20; index++) registry.register(tool(index));
    const projected = await project();
    expect(projected.tools.map((item) => item.id)).toEqual(ids);
    expect(projected.prompt).toContain("mcp.invoke");
    store.updateSession(id, { mcpServerIds: ["fixture"] });
    expect((await run(`return await tools.call("mcp.invoke", {toolId:${JSON.stringify(tool(0).id)}, args:{path:"a"}})`)).status).toBe("completed");
  });

  it("discovers oversized contracts as history cards without declaring them in tools[]", async () => {
    const large = { ...tool(1), description: "Detailed capability contract. ".repeat(10000) };
    
    expect(capabilityContract(large, false).tokens).toBeLessThan(200);
    registry.register(large);
    const ids = [tool(0).id, large.id];
    const found = await discover(ids);
    expect(found.contracts.map((item) => item.id)).toEqual(ids);
    expect(found.contracts[1].description).toContain("Detailed capability contract.");
    expect((await project()).tools.map((item) => item.id)).not.toEqual(expect.arrayContaining(ids));
  });

  it("removes unavailable tools from persisted disclosure and rejects stale execution", async () => {
    await discover([tool(0).id]);
    await project();
    registry = new ToolRegistry();
    expect((await project()).tools.map((item) => item.id)).not.toContain(tool(0).id);
    expect(readDisclosure(store.getSession(id).sessionMetadata?.capabilityDisclosure, id).entries).toEqual([]);
    expect((await run(`return await tools.call(${JSON.stringify(tool(0).id)}, {path:"a"})`)).status).toBe("denied");
  });

  it("reduces first-request schema tokens by at least 50% for 100 extra tools", async () => {
    for (let index = 0; index < 100; index++) registry.register(tool(index));
    const serialize = async (definitions: ReturnType<ToolRegistry["listForSession"]>) => {
      const { tools } = buildLoopToolSet(definitions);
      return JSON.stringify(await Promise.all(Object.entries(tools).map(async ([name, value]) => ({
        name, description: value.description, inputSchema: await asSchema(value.inputSchema).jsonSchema,
      }))));
    };
    const full = countTokens(await serialize(registry.listForSession(id).filter((tool) => !["agent.discover", "agent.execute"].includes(tool.id))));
    const reduced = countTokens(await serialize((await project()).tools));
    expect(reduced / full).toBeLessThanOrEqual(0.5);
    console.info("capability-schema-baseline", { full, reduced, ratio: reduced / full });
  });
});
