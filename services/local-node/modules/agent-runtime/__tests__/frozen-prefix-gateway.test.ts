import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import * as z from "zod/v4";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { agentRuntimeStore as store } from "../session-store.js";
import { agentSessionRuntime } from "../session-runtime.js";
import { ToolRegistry } from "../tool-registry.js";
import { ensureSynaxAgentRegistered } from "../synax/index.js";
import { resetAgentRuntimeFixtures } from "./agent-runtime-fixtures.js";
import { setSessionWorkspaceRoot, clearSessionWorkspaceRoot } from "../tools/workspace.js";
import { buildLoopToolSet } from "../loop-ai-tools.js";
import { capabilityContract } from "../native-capabilities/disclosure.js";
import { asSchema } from "../../../infrastructure/llm-runtime/tool-schema.js";
import { systemPromptSignature, type SystemPromptInputs } from "../system-prompt-freeze.js";
import { writeInheritHints, renderInheritHintsSection } from "../inherit-hints.js";
import { nearestMcpToolIds } from "../mcp-neighbors.js";
import { renderFrozenMcpDirectory } from "../native-capabilities/directory.js";
import { stripJsonSchemaDefaults, wireToolDescription } from "../wire-description.js";
import { measurePromptAttribution } from "../prompt-attribution.js";
import type { RegisteredTool } from "../contracts.js";

let registry: ToolRegistry;
let id: string;
let dir: string;
const projectId = "frozen-prefix-gateway-test";

function tool(index: number, extras: Partial<RegisteredTool> = {}): RegisteredTool {
  return {
    id: `mcp.fixture.read_${index}`,
    label: `Read ${index}`,
    category: "mcp",
    mutability: "read",
    resumeBehavior: "none",
    codeModeReadOnly: true,
    description: `Read fixture ${index} with a path, filter and output limit. Return the matching records.`,
    progressiveDetails: "Include full-page images and retry failed pages.",
    inputSchema: z.object({
      path: z.string().describe("Relative path inside the workspace"),
      filter: z.string().default("all").optional(),
    }),
    execute: () => ({ result: { ok: true, index }, displaySummary: "Read fixture", artifacts: [] }),
    ...extras,
  };
}

const project = () => registry.capabilities.project(id, registry.listForSession(id));

beforeEach(async () => {
  vi.unstubAllEnvs();
  delete process.env.SYNAX_LEGACY_MCP_TOOL_DECLARATION;
  vi.stubEnv("SYNAX_NATIVE_CAPABILITIES", "1");
  await resetAgentRuntimeFixtures();
  ensureSynaxAgentRegistered();
  registry = new ToolRegistry();
  id = agentSessionRuntime.create({
    projectId,
    profileId: "synax",
    prompt: "Gateway test",
    permissionTier: "unrestricted",
  }).id;
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "synax-frozen-prefix-"));
  fs.writeFileSync(path.join(dir, "a.txt"), "hello");
  setSessionWorkspaceRoot(id, dir);
  registry.register(tool(0));
});

afterEach(() => {
  vi.unstubAllEnvs();
  if (id) clearSessionWorkspaceRoot(id);
  if (dir) fs.rmSync(dir, { recursive: true, force: true });
});

describe("wire surface", () => {
  it("does not join progressiveDetails back into the declared description", () => {
    const definition = tool(0);
    const { tools } = buildLoopToolSet([definition]);
    const [modelTool] = Object.values(tools);
    expect(modelTool.description).toBe(wireToolDescription(definition.description));
    expect(modelTool.description).not.toContain("full-page images");
    const contract = capabilityContract(definition, false);
    expect(contract.description).toBe(wireToolDescription(definition.description));
    expect(contract.description).not.toContain("full-page images");
  });

  it("strips JSON Schema defaults from the model payload but keeps them in Zod", () => {
    const definition = tool(0);
    const schema = asSchema(definition.inputSchema).jsonSchema as Record<string, unknown>;
    const properties = schema.properties as Record<string, Record<string, unknown>>;
    expect(properties.filter.default).toBeUndefined();
    expect(definition.inputSchema!.parse({ path: "a.txt" })).toEqual({ path: "a.txt", filter: "all" });
    expect(stripJsonSchemaDefaults({ type: "string", default: "x" })).toEqual({ type: "string" });
  });
});

describe("frozen tools[] and mcp.invoke", () => {
  it("freezes tools[] without individual MCP schemas and keeps that set stable", async () => {
    const first = await project();
    const ids = first.tools.map((entry) => entry.id);
    expect(ids).toContain("mcp.invoke");
    expect(ids).not.toContain(tool(0).id);
    expect(ids).toEqual([...ids].sort((a, b) => a.localeCompare(b)));
    store.updateSession(id, { mcpServerIds: ["fixture"] });
    registry.register(tool(1));
    const second = await project();
    expect(second.tools.map((entry) => entry.id)).toEqual(ids);
    expect(second.prompt).toBe(first.prompt);
    expect(second.prompt).toContain("mcp.invoke");
    expect(second.prompt).not.toContain("Sandbox-composable IDs");
  });

  it("invokes a directory id directly and returns neighbours for an unknown id", async () => {
    await project();
    store.updateSession(id, { mcpServerIds: ["fixture"] });
    const invoked = await registry.execute(id, "mcp.invoke", {
      toolId: tool(0).id,
      args: { path: "a.txt" },
    });
    expect(invoked.toolResult?.result).toMatchObject({ ok: true, index: 0 });
    const missing = await registry.execute(id, "mcp.invoke", {
      toolId: "mcp.fixture.read_missing",
      args: {},
    });
    const result = missing.toolResult?.result as { code?: string; neighbors?: string[] };
    expect(result.code).toBe("MCP_TOOL_NOT_FOUND");
    expect(result.neighbors).toEqual(expect.arrayContaining([tool(0).id]));
  });

  it("invokes a runtime tool through the same gateway instead of rejecting its id", async () => {
    
    
    
    await project();
    registry.register({
      ...tool(0),
      id: "browser.navigate",
      label: "Navigate",
      category: "read",
      inputSchema: z.object({ url: z.string() }),
      execute: () => ({ result: { navigated: true }, displaySummary: "Navigated", artifacts: [] }),
    });
    const invoked = await registry.execute(id, "mcp.invoke", {
      toolId: "browser.navigate",
      args: { url: "http://127.0.0.1:9/" },
    });
    expect(invoked.toolResult?.result).toMatchObject({ navigated: true });
  });

  it("names an unloaded directory id instead of calling it an MCP id", async () => {
    await project();
    
    
    const frozen = store.getSession(id).sessionMetadata?.frozenToolSurface as {
      directoryIds?: string[];
    };
    store.updateSessionMetadata(id, {
      frozenToolSurface: {
        ...frozen,
        directoryIds: [...(frozen?.directoryIds ?? []), "browser.evaluate_missing"],
      },
    });
    const unloaded = await registry.execute(id, "mcp.invoke", {
      toolId: "browser.evaluate_missing",
      args: {},
    });
    const listed = unloaded.toolResult?.result as { code?: string; message?: string };
    expect(listed.code).toBe("RUNTIME_TOOL_NOT_LOADED");
    expect(listed.message).toContain("not loaded into its tool surface");

    const unknown = await registry.execute(id, "mcp.invoke", {
      toolId: "browser.never_existed",
      args: {},
    });
    const absent = unknown.toolResult?.result as { code?: string };
    expect(absent.code).toBe("TOOL_NOT_CALLABLE");
  });

  it("keeps agent.discover results out of tools[] and does not promote noteUse", async () => {
    const before = (await project()).tools.map((entry) => entry.id);
    await registry.execute(id, "agent.discover", { ids: [tool(0).id] });
    await registry.execute(id, tool(0).id, { path: "a.txt" });
    const after = (await project()).tools.map((entry) => entry.id);
    expect(after).toEqual(before);
    const disclosure = store.getSession(id).sessionMetadata?.capabilityDisclosure as
      { entries?: Array<{ id: string }> } | undefined;
    expect(disclosure?.entries?.some((entry) => entry.id === tool(0).id) ?? false).toBe(false);
  });

  it("records mid-session mounts for the B layer without changing the frozen directory", async () => {
    const first = await project();
    store.updateSession(id, { mcpServerIds: ["fixture"] });
    registry.register(tool(9));
    const second = await project();
    expect(second.prompt).toBe(first.prompt);
    const frozen = store.getSession(id).sessionMetadata?.frozenToolSurface as { directoryIds?: string[] };
    
    expect(frozen?.directoryIds).toEqual(
      expect.not.arrayContaining(["mcp.fixture.read_9"]),
    );
  });
});

describe("freeze identity", () => {
  const base = (): SystemPromptInputs => ({
    profileId: "synax",
    locale: "zh",
    permissionTier: "unrestricted",
    permissionRules: [],
    availableToolIds: ["file.read", "mcp.invoke"],
    sections: {
      skills: "index",
      playbookGuide: "optional workflow entry",
      capabilities: "directory",
    },
  });

  it("refreshes when an optional workflow entry becomes available", () => {
    expect(systemPromptSignature(base())).not.toBe(systemPromptSignature({
      ...base(),
      sections: { ...base().sections, playbookGuide: null },
    }));
  });
});

describe("inherit hints", () => {
  it("writes MCP hints into metadata instead of seeding a child disclosure set", () => {
    const parent = store.getSession(id);
    store.appendToolCall({
      id: "tc_hint",
      sessionId: id,
      runId: null,
      stepId: null,
      modelToolCallId: null,
      toolId: tool(0).id,
      category: "mcp",
      mutability: "read",
      argsHash: "x",
      inputSummary: "hint",
      inputRef: null,
      outputSummary: "ok",
      outputRef: null,
      status: "completed",
      permissionDecisionId: null,
      startedAt: new Date().toISOString(),
      endedAt: new Date().toISOString(),
      error: null,
    } as never);
    const child = agentSessionRuntime.create({
      projectId,
      profileId: "synax",
      prompt: "child",
      permissionTier: "unrestricted",
    });
    writeInheritHints(store, parent, child.id);
    expect(store.getSession(child.id).sessionMetadata?.capabilityDisclosure).toBeUndefined();
    expect(renderInheritHintsSection(store.getSession(child.id))).toContain(tool(0).id);
  });
});

describe("helpers", () => {

  it("packs a frozen directory without frequency ranking and measures tokens", () => {
    const tools = [0, 1, 2].map((index) => tool(index));
    const directory = renderFrozenMcpDirectory(tools, 2_000);
    expect(directory.ids).toEqual(tools.map((item) => item.id).sort());
    expect(directory.text).toContain("mcp.fixture");
    expect(nearestMcpToolIds("mcp.fixture.reed_2", directory.ids)[0]).toBe("mcp.fixture.read_2");
    const attribution = measurePromptAttribution({ a: "hello", b: "" });
    expect(attribution.tokens.a).toBeGreaterThan(0);
    expect(attribution.tokens.b).toBe(0);
    expect(attribution.totalTokens).toBe(attribution.tokens.a);
  });
});
