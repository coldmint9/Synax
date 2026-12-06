import { describe, expect, it } from "vitest";
import { buildFlowRouterMessages } from "../router-model-adapter.js";
import type { FlowRouterModelInput } from "../router-model-adapter.js";

const input = {
  projectId: "p1",
  channel: { id: "c1", kind: "container", name: "开发群" },
  batch: [{ messageId: "m1", text: "再补一下", at: "2026-11-27T00:00:00.000Z" }],
  recent: [],
  threads: [],
  members: [{ agentId: "a1", name: "阿澈", role: "默认能力", joinedSeq: 1 }],
  candidateRoles: [],
  workspaces: [],
  memberAgent: true,
} as unknown as FlowRouterModelInput;

describe("flow router prompt", () => {
  it("tells the model to continue when it cannot tell new vs continue", () => {
    const messages = buildFlowRouterMessages(input);
    const system = messages.find((message) => message.role === "system")?.content ?? "";
    expect(system).toContain("分不清新开还是续写时，选 continue");
    expect(system).not.toContain("分不清新开还是续写时，选 new_thread");
  });
});
