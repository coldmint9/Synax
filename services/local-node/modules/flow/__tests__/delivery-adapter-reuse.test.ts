








import { describe, expect, it } from "vitest";
import { FlowDeliveryAdapter } from "../delivery-adapter.js";
import { FakeFlowRuntime, type FakeRun } from "./fake-flow-runtime.js";

const SESSION = "ars_flow_member_1";

async function harness() {
  const runtime = new FakeFlowRuntime();
  await runtime.createSession({
    sessionId: SESSION,
    projectId: "p1",
    profileId: "synax",
    prompt: "工作",
    metadata: { flow: { channelId: "ch1", agentId: "dbg", role: "member" } },
  });
  const adapter = new FlowDeliveryAdapter(runtime);
  
  const existing = (requestId: string, status: string, stopReason?: string) => {
    const run: FakeRun = {
      runId: `run_${requestId}`,
      requestId,
      status,
      message: "上一批",
      origin: "agent",
      mode: "turn",
      ...(stopReason ? { stopReason } : {}),
    };
    runtime.sessions.get(SESSION)!.runs.push(run);
  };
  return { runtime, adapter, existing };
}

const reasonOf = (outcome: Awaited<ReturnType<FlowDeliveryAdapter["deliver"]>>) => (outcome.kind === "rejected" ? outcome.reason : "");

describe("FlowDeliveryAdapter.deliver on an existing request id", () => {
  it.each(["failed", "interrupted", "cancelled"] as const)("已存在的 %s 运行算拒绝，不算已投递", async (status) => {
    const { runtime, adapter, existing } = await harness();
    existing("req-dead", status, "provider error");

    const outcome = await adapter.deliver(SESSION, "req-dead", "这一批", { origin: "agent", mode: "turn" });

    expect(outcome.kind).toBe("rejected");
    
    expect(reasonOf(outcome)).toContain("run_req-dead");
    expect(reasonOf(outcome)).toContain("provider error");
    
    expect(runtime.submits).toHaveLength(0);
  });

  it.each(["queued", "running", "completed"] as const)("已存在的 %s 运行仍算已投递（重放同一次提交）", async (status) => {
    const { adapter, existing } = await harness();
    existing("req-live", status);

    const outcome = await adapter.deliver(SESSION, "req-live", "这一批", { origin: "agent", mode: "turn" });

    expect(outcome).toEqual({ kind: "accepted", runId: "run_req-live", reused: true });
  });

  it("submit 报错后才发现同一个 requestId 的运行已经失败：也判拒绝", async () => {
    const { runtime, adapter } = await harness();
    
    
    runtime.afterAdmit = (sessionId, requestId) => {
      const admitted = runtime.sessions.get(sessionId)!.runs.find((run) => run.requestId === requestId)!;
      admitted.status = "failed";
      throw new Error("socket hang up");
    };

    const outcome = await adapter.deliver(SESSION, "req-late", "这一批", { origin: "agent", mode: "turn" });

    expect(outcome.kind).toBe("rejected");
    
    expect(reasonOf(outcome)).toContain(runtime.sessions.get(SESSION)!.runs.at(-1)!.runId);
    expect(reasonOf(outcome)).toContain("失败");
  });

  it("没有那个 requestId 时照常提交一次", async () => {
    const { runtime, adapter } = await harness();

    const outcome = await adapter.deliver(SESSION, "req-new", "这一批", { origin: "agent", mode: "turn" });

    expect(outcome.kind).toBe("accepted");
    expect(outcome.kind === "accepted" ? outcome.reused : null).toBe(false);
    expect(runtime.submits.map((submit) => submit.requestId)).toEqual(["req-new"]);
  });
});
