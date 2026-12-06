import { describe, expect, it } from "vitest";
import type { AgentSession } from "../../../adapters/transport/agentRuntime";
import { activeSubagents } from "../subagentActivity";

function child(id: string, status: AgentSession["status"]): AgentSession {
  return {
    id,
    status,
    parentSessionId: "parent",
    childSessionIds: [],
  } as AgentSession;
}

describe("activeSubagents", () => {
  it("treats a cache the list has not read yet as no activity", () => {
    expect(activeSubagents(undefined)).toEqual([]);
    expect(activeSubagents([])).toEqual([]);
  });

  it("keeps every status that can still report work", () => {
    const children = [
      child("queued", "queued"),
      child("running", "running"),
      child("stopping", "stopping"),
      child("input", "waiting_input"),
      child("permission", "waiting_permission"),
    ];

    expect(activeSubagents(children).map((item) => item.id)).toEqual([
      "queued",
      "running",
      "stopping",
      "input",
      "permission",
    ]);
  });

  it("drops children that settled or were parked", () => {
    const children = [
      child("completed", "completed"),
      child("failed", "failed"),
      child("cancelled", "cancelled"),
      child("interrupted", "interrupted"),
      child("paused", "paused"),
    ];

    expect(activeSubagents(children)).toEqual([]);
  });
});
