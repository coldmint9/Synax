import { describe, expect, it } from "vitest";
import {
  FLOW_BUILTIN_MEMBER_AGENT_ID,
  FLOW_BUILTIN_MEMBER_NAME,
  FLOW_DEFAULT_MEMBER_MODE,
  FLOW_MEMBER_MODES,
  flowEntryEnabled,
  flowMemberAgentEnabled,
  flowMemberMode,
  flowThreadStatusActive,
  type FlowMemberMode,
  type FlowThread,
} from "./flow.js";

describe("flowEntryEnabled", () => {
  it("treats a missing switch as on, including configs written before it existed", () => {
    expect(flowEntryEnabled(undefined)).toBe(true);
    expect(flowEntryEnabled(null)).toBe(true);
    expect(flowEntryEnabled({})).toBe(true);
  });

  it("stays on while the user keeps it on", () => {
    expect(flowEntryEnabled({ enabled: true })).toBe(true);
  });

  it("closes only on an explicit false", () => {
    expect(flowEntryEnabled({ enabled: false })).toBe(false);
  });
});

describe("flowMemberAgentEnabled", () => {
  it("treats a missing switch as on, including configs written before it existed", () => {
    expect(flowMemberAgentEnabled(undefined)).toBe(true);
    expect(flowMemberAgentEnabled(null)).toBe(true);
    expect(flowMemberAgentEnabled({})).toBe(true);
  });

  it("stays on while the user keeps it on", () => {
    expect(flowMemberAgentEnabled({ memberAgent: true })).toBe(true);
  });

  it("turns off only on an explicit false", () => {
    expect(flowMemberAgentEnabled({ memberAgent: false })).toBe(false);
  });
});

describe("flowMemberMode", () => {
  it("reads a missing mode as auto, including members saved before modes existed", () => {
    expect(FLOW_DEFAULT_MEMBER_MODE).toBe("auto");
    expect(FLOW_MEMBER_MODES).toEqual(["auto", "goal", "super"]);
    expect(flowMemberMode(undefined)).toBe("auto");
    expect(flowMemberMode(null)).toBe("auto");
    expect(flowMemberMode({})).toBe("auto");
  });

  it("falls back to auto for a value outside the contract", () => {
    expect(flowMemberMode({ mode: "plan" as FlowMemberMode })).toBe("auto");
    expect(flowMemberMode({ mode: "" as FlowMemberMode })).toBe("auto");
  });

  it.each(FLOW_MEMBER_MODES)("keeps the legal mode %s", (mode) => {
    expect(flowMemberMode({ mode })).toBe(mode);
  });
});

describe("built-in member", () => {
  it("ships with a fixed identity and the Flow 助手 name", () => {
    expect(typeof FLOW_BUILTIN_MEMBER_AGENT_ID).toBe("string");
    expect(FLOW_BUILTIN_MEMBER_AGENT_ID.length).toBeGreaterThan(0);
    expect(FLOW_BUILTIN_MEMBER_NAME).toBe("Flow 助手");
  });
});

describe("FlowThread.mode", () => {
  const thread: FlowThread = {
    id: "thread-1",
    channelId: "channel-1",
    projectId: "project-alpha",
    ownerAgentId: FLOW_BUILTIN_MEMBER_AGENT_ID,
    rootSessionId: "session-1",
    title: "Ship the fix",
    brief: "Make the failing check pass.",
    status: "running",
    revision: 1,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };

  it("may be absent without changing how a thread is read", () => {
    expect(thread.mode).toBeUndefined();
    expect(flowThreadStatusActive(thread.status)).toBe(true);
  });

  it.each(["chat", "goal", "super"] as const)("carries the workflow mode %s", (mode) => {
    expect({ ...thread, mode }.mode).toBe(mode);
  });
});
