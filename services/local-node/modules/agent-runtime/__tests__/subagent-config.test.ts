import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { agentSessionRuntime } from "../session-runtime.js";
import { agentRuntimeStore as store } from "../session-store.js";
import { toolRegistry } from "../tool-registry.js";
import { createConfiguredSubagent, createInteractiveSideChat } from "../subagent-delegation.js";
import { subagentTemplates } from "../subagent-templates.js";
import { prepareTurnReferences } from "../turn-references.js";
import { applySessionPermissionUpdate, readSessionPermissionConfig } from "../session-permissions.js";
import { permissionTierFromRules } from "../permission-tiers.js";
import { permissionPolicy } from "../permission-policy.js";
import { businessStore } from "../../../infrastructure/persistence/business-store.js";
import { updateGlobalConfig } from "../../../infrastructure/runtime/config/config-store.js";
import { ensureSynaxAgentRegistered } from "../synax/index.js";
import { resetAgentRuntimeFixtures, admitActiveFixtureRun } from "./agent-runtime-fixtures.js";
import { openWithdrawnToolsForTests } from "../withdrawn-tools.js";
import { recordSessionFileRead } from "../read-tracker.js";
import type { ToolExecutionInput } from "../contracts.js";
import { inputQueueRuntime } from "../input-queue-runtime.js";
import type {
  SuperCodingConfig,
  SuperModelOption,
} from "../../../../../packages/contracts/super-coding.js";

let root: string;
let parentId: string;
const input = () => ({ sessionId: parentId, toolId: "subagent.delegate", args: {}, category: "task", mutability: "task" }) as ToolExecutionInput;
const template = { name: "审查助手", description: "检查实现风险", instructions: "保留现有实现，报告具体风险。", access: "read-only" as const };

const modelPool = (overrides: Partial<SuperCodingConfig> = {}): SuperCodingConfig =>
  ({ models: [], routes: [], defaultModel: "", maxNodes: 8, maxConcurrent: 5, ...overrides });
const poolEntry = (id: string, enabled = true): SuperModelOption => ({ id, label: id, enabled, tags: [] });
const poolConnections = {
  openai: { providerId: "openai", apiKey: "sk-test", baseUrl: "https://api.openai.com/v1" },
  anthropic: { providerId: "anthropic", apiKey: "sk-test", baseUrl: "https://api.anthropic.com/v1" },
};
const childModel = (child: { sessionMetadata?: unknown }) =>
  ((child.sessionMetadata as { backend?: { model?: string } } | undefined)?.backend?.model);
beforeEach(async () => {
  await resetAgentRuntimeFixtures();
  
  openWithdrawnToolsForTests();
  ensureSynaxAgentRegistered();
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "synax-generic-")));
  parentId = agentSessionRuntime.create({ projectId: "project-alpha", profileId: "synax", prompt: "Implement", workDir: root,
    permissionTier: "unrestricted", sessionMetadata: { mode: "chat" } }).id;
});
afterEach(async () => { await store.flush(); await businessStore.flush(); fs.rmSync(root, { recursive: true, force: true }); });

describe("generic subagent configuration", () => {
  it("enforces the child limit even when the parent delegates concurrently", async () => {
    const results = await Promise.allSettled(Array.from({ length: 6 }, (_, index) =>
      createConfiguredSubagent(input(), { prompt: `Inspect area ${index}`, profile: { access: "read-only" } })));
    expect(results.filter(result => result.status === "fulfilled")).toHaveLength(5);
    expect(results.filter(result => result.status === "rejected")).toHaveLength(1);
    expect(store.getSession(parentId).childSessionIds).toHaveLength(5);
  });
  it("frees a delegation slot as soon as its child is settled, even if the row still runs", async () => {
    const settled = await Promise.all(Array.from({ length: 5 }, (_, index) =>
      createConfiguredSubagent(input(), { prompt: `Inspect area ${index}`, profile: { access: "read-only" } })));
    
    for (const { child } of settled)
      store.updateSessionMetadata(child.id, { subagentTask: { state: "failed", phase: "failed" } });
    await expect(createConfiguredSubagent(input(), { prompt: "Inspect the retry", profile: { access: "read-only" } }))
      .resolves.toMatchObject({ child: { parentSessionId: parentId } });
  });
  it("automatically inherits parent tools and authorization and supports shell execution", async () => {
    const { child } = await createConfiguredSubagent(input(), { prompt: "Check the workspace" });
    expect(child.profileId).toBe("subagent");
    const tools = toolRegistry.listForSession(child.id).map(tool => tool.id);
    expect(tools).toContain("bash"); expect(tools).toContain("file.write");
    expect(tools).not.toContain("subagent.delegate"); expect(tools).not.toContain("human.ask");
    const call = await toolRegistry.execute(child.id, "bash", { command: "printf inherited" });
    expect(call.record).toMatchObject({ status: "completed", outputRef: { stdout: "inherited" } });
    expect(store.listPermissions(child.id).some(item => item.action === "ask")).toBe(false);
  });
  it("creates an interactive child that shares the primary session's tools without the task orchestrator", async () => {
    const child = await createInteractiveSideChat(parentId, "Temporary side conversation.");
    expect(child.profileId).toBe("subagent");
    expect(child.parentSessionId).toBe(parentId);
    expect(child.sessionMetadata?.subagentProfile).toMatchObject({
      profile: { access: "inherit" },
    });
    const tools = toolRegistry.listForSession(child.id).map((tool) => tool.id);
    expect(tools).toEqual(expect.arrayContaining(["file.read", "file.write"]));
    expect(tools).not.toContain("subagent.delegate");
    expect(store.getSession(parentId).childSessionIds).toContain(child.id);
  });
  it("keeps scoped writers within their files and checks shell writes against the scope", async () => {
    const { child } = await createConfiguredSubagent(input(), { prompt: "Implement", profile: { writeScope: ["src"] } });
    const tools = toolRegistry.listForSession(child.id).map(tool => tool.id);
    expect(tools).toContain("bash");
    expect(tools).toContain("python.run");
    
    expect(tools).not.toContain("run");
    fs.mkdirSync(path.join(root, "src"));
    const inside = await toolRegistry.execute(child.id, "bash", { command: "printf ok > src/a.txt" });
    expect(inside.record.status, inside.record.error ?? "").toBe("completed");
    expect(fs.readFileSync(path.join(root, "src/a.txt"), "utf8")).toBe("ok");
    const outside = await toolRegistry.execute(child.id, "bash", { command: "printf bad > other.txt" });
    expect(outside.record.error).toContain("writeScope");
    expect(fs.existsSync(path.join(root, "other.txt"))).toBe(false);
    expect((await toolRegistry.execute(child.id, "file.write", { path: "other.txt", content: "bad" })).record.error).toContain("writeScope");
  });
  it("checks edit paths against writeScope", async () => {
    const { child } = await createConfiguredSubagent(input(), {
      prompt: "Implement", profile: { writeScope: ["src"], capabilities: ["file.edit", "file.multi_edit"] },
    });
    fs.mkdirSync(path.join(root, "src"));
    fs.writeFileSync(path.join(root, "src/a.ts"), "old\n");
    fs.writeFileSync(path.join(root, "other.ts"), "old\n");
    const denied = await toolRegistry.execute(child.id, "file.edit", {
      file_path: "other.ts", old_string: "old", new_string: "new",
    });
    expect(denied.record.error).toContain("writeScope");
    expect(fs.readFileSync(path.join(root, "other.ts"), "utf8")).toBe("old\n");

    recordSessionFileRead(child.id, "src/a.ts");
    const allowed = await toolRegistry.execute(child.id, "file.edit", {
      file_path: "src/a.ts", old_string: "old", new_string: "new",
    });
    expect(allowed.record.status, allowed.record.error ?? "").toBe("completed");
    expect(fs.readFileSync(path.join(root, "src/a.ts"), "utf8")).toBe("new\n");
  });

  it("creates a delegated child and a side chat at the parent's tier", async () => {
    const { child } = await createConfiguredSubagent(input(), { prompt: "Check the workspace" });
    expect(readSessionPermissionConfig(child.sessionMetadata).permissionTier).toBe("unrestricted");
    const chat = await createInteractiveSideChat(parentId, "Side question.");
    expect(readSessionPermissionConfig(chat.sessionMetadata).permissionTier).toBe("unrestricted");
    const autoParent = agentSessionRuntime.create({ projectId: "project-alpha", profileId: "synax",
      prompt: "Auto parent", workDir: root, permissionTier: "auto", sessionMetadata: { mode: "chat" } });
    const autoChild = await createConfiguredSubagent(
      { ...input(), sessionId: autoParent.id }, { prompt: "Check the workspace" });
    expect(readSessionPermissionConfig(autoChild.child.sessionMetadata).permissionTier).toBe("auto");
    expect(readSessionPermissionConfig(
      (await createInteractiveSideChat(autoParent.id, "Side question.")).sessionMetadata).permissionTier).toBe("auto");
  });
  it("puts a default child's effective rules at the parent's tier, not at auto", async () => {
    const { child } = await createConfiguredSubagent(input(), { prompt: "Implement the change" });
    const openRules = store.getSession(child.id).permissionRules;
    expect(permissionTierFromRules(openRules)).toBe("unrestricted");
    expect(openRules.some((rule) => rule.gate === "delete" && rule.action === "ask")).toBe(false);
    const autoParent = agentSessionRuntime.create({ projectId: "project-alpha", profileId: "synax",
      prompt: "Auto parent", workDir: root, permissionTier: "auto", sessionMetadata: { mode: "chat" } });
    const autoChild = await createConfiguredSubagent({ ...input(), sessionId: autoParent.id },
      { prompt: "Implement the change" });
    const autoRules = store.getSession(autoChild.child.id).permissionRules;
    expect(permissionTierFromRules(autoRules)).toBe("auto");
    expect(autoRules.some((rule) => rule.gate === "delete" && rule.action === "ask")).toBe(true);
  });
  it("follows a parent that only records its tier in its rules", async () => {
    
    store.updateSession(parentId, {
      sessionMetadata: { ...store.getSession(parentId).sessionMetadata, permissionTier: undefined },
    });
    expect(readSessionPermissionConfig(store.getSession(parentId).sessionMetadata).permissionTier).toBeUndefined();
    const { child } = await createConfiguredSubagent(input(), { prompt: "Check the workspace" });
    expect(readSessionPermissionConfig(child.sessionMetadata).permissionTier).toBe("unrestricted");
    expect(readSessionPermissionConfig(
      (await createInteractiveSideChat(parentId, "Side question.")).sessionMetadata).permissionTier).toBe("unrestricted");
  });
  it("keeps a read-only child's denials under an unrestricted parent", async () => {
    const { child } = await createConfiguredSubagent(input(), { prompt: "Inspect", profile: { access: "read-only" } });
    expect(readSessionPermissionConfig(child.sessionMetadata).permissionTier).toBe("unrestricted");
    const denyWrite = () => permissionPolicy.evaluate({ sessionId: child.id, category: "write", internalGate: "write",
      pattern: "blocked.txt", rules: store.getSession(child.id).permissionRules, isSubSession: true,
      metadata: { toolId: "file.write", args: { path: "blocked.txt" }, mutability: "write" } }).action;
    expect(denyWrite()).toBe("deny");
    applySessionPermissionUpdate(parentId, { permissionTier: "auto" });
    
    expect(readSessionPermissionConfig(store.getSession(child.id).sessionMetadata).permissionTier).toBe("auto");
    expect(denyWrite()).toBe("deny");
  });
  it("keeps a read-only child's denials when the parent widens its tier", async () => {
    const autoParent = agentSessionRuntime.create({ projectId: "project-alpha", profileId: "synax",
      prompt: "Auto parent", workDir: root, permissionTier: "auto", sessionMetadata: { mode: "chat" } });
    const { child } = await createConfiguredSubagent({ ...input(), sessionId: autoParent.id },
      { prompt: "Inspect", profile: { access: "read-only" } });
    const decide = (category: "write" | "task", internalGate: "write" | "task", toolId: string) =>
      permissionPolicy.evaluate({ sessionId: child.id, category, internalGate, pattern: "*",
        rules: store.getSession(child.id).permissionRules, isSubSession: true,
        metadata: { toolId, args: {}, mutability: category === "write" ? "write" : "task" } }).action;
    expect(decide("write", "write", "file.write")).toBe("deny");
    applySessionPermissionUpdate(autoParent.id, { permissionTier: "unrestricted" });
    
    expect(readSessionPermissionConfig(store.getSession(child.id).sessionMetadata).permissionTier).toBe("unrestricted");
    expect(decide("write", "write", "file.write")).toBe("deny");
    expect(decide("task", "task", "subagent.delegate")).toBe("deny");
  });
  it("inherits a parent permission revocation without retaining an old allow", async () => {
    const { child } = await createConfiguredSubagent(input(), { prompt: "Implement" });
    applySessionPermissionUpdate(parentId, { permissionOverrides: { write: "deny" } });
    const call = await toolRegistry.execute(child.id, "file.write", { path: "no.txt", content: "bad" });
    expect(["failed", "denied"]).toContain(call.record.status);
    expect(fs.existsSync(path.join(root, "no.txt"))).toBe(false);
  });
  it("preserves saved instructions and restrictive access when the parent configures a template", async () => {
    const saved = subagentTemplates.save(template);
    const { child } = await createConfiguredSubagent(input(), { prompt: "Inspect", templateId: saved.id, profile: { instructions: "Focus on concurrency." } });
    const config = child.sessionMetadata?.subagentProfile as { profile: { instructions: string } };
    expect(config.profile.instructions).toContain(template.instructions);
    expect(config.profile.instructions).toContain("Focus on concurrency.");
    expect(toolRegistry.listForSession(child.id).map(tool => tool.id)).not.toContain("file.write");
    await expect(createConfiguredSubagent(input(), { prompt: "Inspect", templateId: saved.id, profile: { access: "inherit" } })).rejects.toThrow(/cannot be expanded/);
  });
  it("uses an immutable selected template through queued input and defaults delegation to it", async () => {
    const saved = subagentTemplates.save(template); await businessStore.flush();
    const run = await admitActiveFixtureRun(parentId);
    const [queued] = await inputQueueRuntime.enqueue(parentId, { message: "Review", references: [{ kind: "subagent", id: saved.id }] });
    subagentTemplates.save({ ...template, instructions: "Changed later" }, saved.id); await businessStore.flush();
    const context = prepareTurnReferences(parentId, queued.references, undefined, queued.referenceContext?.subagentProfiles)!;
    store.updateRun(run.id, { metadata: { ...store.getRun(run.id).metadata, turnReferences: context } });
    const { child } = await createConfiguredSubagent(input(), { prompt: "Review" });
    expect(child.sessionMetadata?.subagentProfile).toMatchObject({ templateId: saved.id, profile: { instructions: template.instructions } });
    expect(context.content).toContain(saved.id);
    expect((await inputQueueRuntime.list(parentId))[0].referenceContext?.subagentProfiles?.[0].instructions).toBe(template.instructions);
  });
  it("rejects unavailable or recursive capabilities and ignores no saved restrictions", async () => {
    await expect(createConfiguredSubagent(input(), { prompt: "Task", profile: { capabilities: ["subagent.delegate"] } })).rejects.toThrow(/unavailable/);
    const saved = subagentTemplates.save({ ...template, enabled: false });
    expect(() => prepareTurnReferences(parentId, [{ kind: "subagent", id: saved.id }])).toThrow(/disabled/);
    await expect(createConfiguredSubagent(input(), { prompt: "Task", templateId: saved.id })).rejects.toThrow(/disabled/);
  });
  it("rejects an unconfigured child model before the child session exists", async () => {
    await expect(createConfiguredSubagent(input(), { prompt: "Inspect", profile: { model: "deep" } }))
      .rejects.toThrow(/thinking mode, not a model/);
    await expect(createConfiguredSubagent(input(), { prompt: "Inspect", profile: { model: "openai/gpt-4o-mini" } }))
      .rejects.toThrow(/not a configured model/);
    expect(store.getSession(parentId).childSessionIds).toHaveLength(0);
  });
  it("normalizes a configured model to an exact ref on the child", async () => {
    updateGlobalConfig({ providerConnections: { openai: {
      providerId: "openai", apiKey: "sk-test", baseUrl: "https://api.openai.com/v1" } } }, "subagent-model-test");
    const { child } = await createConfiguredSubagent(input(), { prompt: "Inspect", profile: { model: "gpt-4o-mini" } });
    expect((child.sessionMetadata?.backend as { model?: string }).model).toBe("openai/gpt-4o-mini");
  });

  it("delegates on the pool default model when the task names none", async () => {
    updateGlobalConfig({ providerConnections: poolConnections, superCoding: modelPool({
      defaultModel: "anthropic/claude-3-5-sonnet-latest",
      models: [poolEntry("openai/gpt-4o-mini")],
    }) }, "subagent-pool-test");
    const { child } = await createConfiguredSubagent(input(), { prompt: "Inspect" });
    expect(childModel(child)).toBe("anthropic/claude-3-5-sonnet-latest");
  });

  it("takes the first enabled pool model when no pool default is set", async () => {
    updateGlobalConfig({ providerConnections: poolConnections, superCoding: modelPool({
      models: [poolEntry("openai/gpt-4o-mini", false), poolEntry("anthropic/claude-3-5-sonnet-latest")],
    }) }, "subagent-pool-test");
    const { child } = await createConfiguredSubagent(input(), { prompt: "Inspect" });
    expect(childModel(child)).toBe("anthropic/claude-3-5-sonnet-latest");
  });

  it("keeps an explicit profile.model over the pool", async () => {
    updateGlobalConfig({ providerConnections: poolConnections, superCoding: modelPool({
      defaultModel: "anthropic/claude-3-5-sonnet-latest",
    }) }, "subagent-pool-test");
    const { child } = await createConfiguredSubagent(input(), { prompt: "Inspect", profile: { model: "openai/gpt-4o-mini" } });
    expect(childModel(child)).toBe("openai/gpt-4o-mini");
  });

  it("inherits the parent model when no pool is configured", async () => {
    updateGlobalConfig({ providerConnections: poolConnections, superCoding: modelPool() }, "subagent-pool-test");
    const { child } = await createConfiguredSubagent(input(), { prompt: "Inspect" });
    
    expect(childModel(child) ?? null).toBeNull();
  });

  it("never fails a delegation on a pool entry that cannot start a turn", async () => {
    updateGlobalConfig({ providerConnections: poolConnections, superCoding: modelPool({
      defaultModel: "openai/retired-model",
    }) }, "subagent-pool-test");
    const { child } = await createConfiguredSubagent(input(), { prompt: "Inspect" });
    expect(childModel(child) ?? null).toBeNull();
  });
});
