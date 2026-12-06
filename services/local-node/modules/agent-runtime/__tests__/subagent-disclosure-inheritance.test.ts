import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import * as z from "zod/v4";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { RegisteredTool, ToolExecutionInput } from "../contracts.js";
import { agentRuntimeStore as store } from "../session-store.js";
import { agentSessionRuntime } from "../session-runtime.js";
import { toolRegistry } from "../tool-registry.js";
import { ensureSynaxAgentRegistered } from "../synax/index.js";
import { inheritDisclosure, readDisclosure } from "../native-capabilities/disclosure.js";
import { createConfiguredSubagent, createInteractiveSideChat } from "../subagent-delegation.js";
import { readInheritHints } from "../inherit-hints.js";
import { resetAgentRuntimeFixtures } from "./agent-runtime-fixtures.js";

const projectId = "project-alpha";
const fixtureIds = ["mcp.fixture.read_0", "mcp.fixture.read_1"];
let root: string;
let parentId: string;

function fixture(index: number): RegisteredTool {
  return {
    id: fixtureIds[index], label: `Read ${index}`, category: "mcp", mutability: "read", resumeBehavior: "none",
    codeModeReadOnly: true,
    description: `Read fixture ${index}.`,
    inputSchema: z.object({ path: z.string() }),
    execute: () => ({ result: { ok: true, index }, displaySummary: "Read fixture", artifacts: [] }),
  };
}
const delegateInput = () => ({ sessionId: parentId, toolId: "subagent.delegate", args: {},
  category: "task", mutability: "task" }) as ToolExecutionInput;
const disclosure = (sessionId: string) =>
  readDisclosure(store.getSession(sessionId).sessionMetadata?.capabilityDisclosure, sessionId);
const hints = (sessionId: string) => readInheritHints(store.getSession(sessionId));

async function useFixturesOnParent() {
  toolRegistry.register(fixture(0));
  toolRegistry.register(fixture(1));
  store.updateSession(parentId, { mcpServerIds: ["fixture"] });
  await toolRegistry.execute(parentId, fixtureIds[0], { path: "a.txt" });
  await toolRegistry.execute(parentId, fixtureIds[1], { path: "a.txt" });
}
const projectChild = (sessionId: string) =>
  toolRegistry.capabilities.project(sessionId, toolRegistry.listForSession(sessionId));

beforeEach(async () => {
  await resetAgentRuntimeFixtures();
  ensureSynaxAgentRegistered();
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "subagent-disclosure-")));
  parentId = agentSessionRuntime.create({ projectId, profileId: "synax", prompt: "Parent task",
    workDir: root, permissionTier: "unrestricted", sessionMetadata: { mode: "chat" } }).id;
});
afterEach(async () => {
  await store.flush();
  fs.rmSync(root, { recursive: true, force: true });
});

describe("inherit hints for delegated children", () => {
  it("puts parent MCP ids in the child brief and keeps the gateway tools[]", async () => {
    await useFixturesOnParent();
    const { child } = await createConfiguredSubagent(delegateInput(),
      { prompt: "Read both fixtures", profile: { capabilities: fixtureIds } }, { pooledModel: false });

    expect(disclosure(child.id).entries).toEqual([]);
    expect(hints(child.id)?.mcpToolIds.sort()).toEqual([...fixtureIds].sort());
    expect(store.getSession(child.id).sessionMetadata?.advertisedCapabilities).toBeUndefined();

    const projected = await projectChild(child.id);
    const projectedIds = projected.tools.map(tool => tool.id);
    expect(projectedIds).toContain("mcp.invoke");
    expect(projectedIds).not.toEqual(expect.arrayContaining(fixtureIds));
    expect(store.listToolCalls(child.id).filter(record => record.toolId === "agent.discover")).toHaveLength(0);
  });

  it("does not hint at a parent MCP tool outside the child's capabilities", async () => {
    await useFixturesOnParent();
    const { child } = await createConfiguredSubagent(delegateInput(),
      { prompt: "Read one fixture", profile: { capabilities: [fixtureIds[0]] } }, { pooledModel: false });

    expect(hints(child.id)?.mcpToolIds).toEqual([fixtureIds[0]]);
    const projected = await projectChild(child.id);
    const projectedIds = projected.tools.map(tool => tool.id);
    expect(projectedIds).toContain("mcp.invoke");
    expect(projectedIds).not.toContain(fixtureIds[0]);
    expect(projectedIds).not.toContain(fixtureIds[1]);
  });

  it("does not seed a disclosure set when the parent uses an MCP tool", async () => {
    await useFixturesOnParent();
    expect(store.getSession(parentId).sessionMetadata?.capabilityDisclosure).toBeUndefined();
    const parentBlob = { version: 1 as const, owner: parentId, entries: [{ id: fixtureIds[0], version: "v1", usedAt: 1 }] };
    expect(readDisclosure(parentBlob, "other-session"))
      .toEqual({ version: 1, owner: "other-session", entries: [] });
  });

  it("rewrites ownership, filters to allowed ids and dedupes while preserving entries", () => {
    const inherited = inheritDisclosure({ version: 1, owner: "parent", entries: [
      { id: "a", version: "v1", usedAt: 7 },
      { id: "b", version: "v2", usedAt: 8 },
      { id: "a", version: "v3", usedAt: 9 },
    ] }, "child", new Set(["a"]));
    expect(inherited).toEqual({ version: 1, owner: "child", entries: [{ id: "a", version: "v1", usedAt: 7 }] });
  });
});

describe("inherit hints for interactive side chats", () => {
  it("hints a new side chat at the parent's MCP ids without seeding tools[]", async () => {
    await useFixturesOnParent();
    const child = await createInteractiveSideChat(parentId, "Side chat");

    expect(disclosure(child.id).entries).toEqual([]);
    expect(hints(child.id)?.mcpToolIds.sort()).toEqual([...fixtureIds].sort());

    const projected = await projectChild(child.id);
    const projectedIds = projected.tools.map(tool => tool.id);
    expect(projectedIds).toContain("mcp.invoke");
    expect(projectedIds).not.toEqual(expect.arrayContaining(fixtureIds));
  });
});
