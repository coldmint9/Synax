












import { describe, expect, it } from "vitest";
import { FlowDeliveryAdapter } from "../delivery-adapter.js";
import { FlowSignalBus } from "../flow-signals.js";
import { composeMemberTurn, FlowMemberInboxService, memberRequestId, stripMemberTurnSuffix } from "../member-inbox-service.js";
import { FLOW_UNKNOWN_ATTEMPTS } from "../mailbox-service.js";
import { MemoryFlowLedger } from "../memory-ledger.js";
import { FlowThreadRepository } from "../thread-repository.js";
import { FakeFlowRuntime, type FakeRun } from "./fake-flow-runtime.js";

const CH = "ch1";
const AG = "ag_89969e14ce18";
const SESSION = "ars_group";

async function harness() {
  const ledger = new MemoryFlowLedger();
  await ledger.createChannel({ channel: { id: CH, projectId: "p1", kind: "container", name: "排障群", memberCap: 8 }, members: [] });
  const repo = new FlowThreadRepository({ ledger, signals: new FlowSignalBus() });
  const runtime = new FakeFlowRuntime();
  const inbox = new FlowMemberInboxService({ repo, delivery: new FlowDeliveryAdapter(runtime), now: () => "2026-11-23T10:00:00.000Z" });
  
  const deadRun = (sessionId: string, requestId: string) => {
    const run: FakeRun = { runId: `run_${requestId}`, requestId, status: "failed", message: "上一批", origin: "agent", mode: "turn", stopReason: "provider error" };
    runtime.sessions.get(sessionId)!.runs.push(run);
  };
  
  const turn = async (sessionId: string) => {
    await runtime.createSession({
      sessionId,
      projectId: "p1",
      profileId: "synax",
      prompt: "工作",
      metadata: { flow: { channelId: CH, agentId: AG, role: "member" } },
    });
    return { sessionId, canStart: async () => true };
  };
  return { inbox, runtime, turn, deadRun };
}

describe("memberRequestId", () => {
  it("带上成员会话：同一个成员在不同会话里不同，范围仍在最后一段", () => {
    const group = memberRequestId(SESSION, 1, 1);
    const direct = memberRequestId("ars_direct", 1, 1);

    expect(group).toBe("flow-member:ars_group:1-1");
    expect(group).not.toBe(direct);
    expect(group.startsWith("flow-member:")).toBe(true);
    expect(group.split(":").at(-1)).toBe("1-1");
  });

  it("重试用新的 id，且不占用运行失败重试的 :retryN", () => {
    expect(memberRequestId(SESSION, 1, 2, 0)).toBe("flow-member:ars_group:1-2");
    expect(memberRequestId(SESSION, 1, 2, 1)).toBe("flow-member:ars_group:1-2:delivery1");
    expect(memberRequestId(SESSION, 1, 2, 3)).toBe("flow-member:ars_group:1-2:delivery3");
    
    
    const base = memberRequestId(SESSION, 1, 2);
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      expect(memberRequestId(SESSION, 1, 2, attempt)).not.toBe(`${base}:retry${attempt}`);
      expect(memberRequestId(SESSION, 1, 2, attempt).startsWith(`${base}:delivery`)).toBe(true);
    }
  });
});

describe("stripMemberTurnSuffix", () => {
  it("剥掉运行的 :retryN 与投递的 :deliveryN，两个叠加也剥干净", () => {
    const base = memberRequestId(SESSION, 1, 2);

    expect(stripMemberTurnSuffix(base)).toBe(base);
    expect(stripMemberTurnSuffix(`${base}:retry1`)).toBe(base);
    expect(stripMemberTurnSuffix(`${base}:delivery2`)).toBe(base);
    
    expect(stripMemberTurnSuffix(`${base}:delivery2:retry1`)).toBe(base);
    expect(stripMemberTurnSuffix(`${base}:retry1:delivery2`)).toBe(base);
    
    
    expect(stripMemberTurnSuffix(memberRequestId("ars_retry9", 1, 1))).toBe("flow-member:ars_retry9:1-1");
  });
});

describe("user message clarification", () => {
  it("prepares even reply-only messages without replacing the exact user wording", () => {
    const text = "查一下 UKPP-101 的当前状态";
    const prompt = composeMemberTurn([{
      index: 1, origin: "agent", kind: "user_message", messageId: "m1", text, replyOnly: true,
      at: "2026-11-23T09:59:00.000Z",
    }]);
    expect(prompt).toContain(text);
    expect(prompt).toContain("保留原名、数值和约束");
    expect(prompt).toContain("在内部做最简澄清后直接回复");
    expect(prompt).toContain("不要用 thread.start 开新事项");
  });
});

describe("FlowMemberInboxService.pump", () => {
  it("caps reply references at 20 and delivers the remaining entries on the next turn", async () => {
    const { inbox, runtime, turn } = await harness();
    const ctx = await turn(SESSION);
    await inbox.enqueue(CH, AG, Array.from({ length: 21 }, (_, i) => ({
      kind: "user_message", messageId: `m${i + 1}`, text: `用户消息 ${i + 1}`, at: "2026-11-23T09:59:00.000Z",
    })));
    expect(await inbox.pump(CH, AG, ctx)).toBe("delivered");
    expect((await inbox.get(CH, AG)).deliveredThrough).toBe(20);
    expect(runtime.submits.at(-1)!.message).not.toContain("m21");
    runtime.finish(SESSION, "completed");
    expect(await inbox.pump(CH, AG, ctx)).toBe("delivered");
    expect((await inbox.get(CH, AG)).deliveredThrough).toBe(21);
    expect(runtime.submits.at(-1)!.message).toContain('replyTo 写 ["m21"]');
  });

  it("用当前会话投递，同一个成员换会话就是新的 request id", async () => {
    const { inbox, runtime, turn } = await harness();
    await inbox.enqueue(CH, AG, [{ kind: "user_message", messageId: "m1", text: "群里问一句", at: "2026-11-23T09:59:00.000Z" }]);

    expect(await inbox.pump(CH, AG, await turn(SESSION))).toBe("delivered");
    const groupRequest = runtime.submits.at(-1)!.requestId;
    expect(groupRequest).toBe(memberRequestId(SESSION, 1, 1));

    
    
    await inbox.enqueue(CH, AG, [{ kind: "user_message", messageId: "m2", text: "私聊里再问一句", at: "2026-11-23T10:01:00.000Z" }]);

    expect(await inbox.pump(CH, AG, await turn("ars_direct"))).toBe("delivered");
    const directRequest = runtime.submits.at(-1)!.requestId;
    expect(directRequest).toBe(memberRequestId("ars_direct", 2, 2));
    expect(directRequest).not.toBe(groupRequest);
  });

  it("batchOf 仍能从 request id 的 :from-through 读回这一批", async () => {
    const { inbox, runtime, turn } = await harness();
    await inbox.enqueue(CH, AG, [
      { kind: "user_message", messageId: "m1", text: "第一句", at: "2026-11-23T09:59:00.000Z" },
      { kind: "user_message", messageId: "m2", text: "第二句", at: "2026-11-23T09:59:30.000Z" },
    ]);

    expect(await inbox.pump(CH, AG, await turn(SESSION))).toBe("delivered");
    const requestId = runtime.submits.at(-1)!.requestId;
    expect(requestId).toBe(memberRequestId(SESSION, 1, 2));

    
    expect((await inbox.batchOf(CH, AG, requestId)).map((entry) => entry.messageId)).toEqual(["m1", "m2"]);
    expect((await inbox.get(CH, AG)).deliveredThrough).toBe(2);
    
    expect(await inbox.batchOf(CH, AG, undefined)).toEqual([]);
    expect(await inbox.batchOf(CH, AG, "flow:thread_1:1-2")).toEqual([]);
    expect(await inbox.batchOf(CH, AG, "flow-member:ars_group")).toEqual([]);
  });

  it("已存在的运行已经失败：换一个新 request id 重投，而不是把成员卡死", async () => {
    const { inbox, runtime, turn, deadRun } = await harness();
    const ctx = await turn(SESSION);
    await inbox.enqueue(CH, AG, [{ kind: "user_message", messageId: "m1", text: "问一句", at: "2026-11-23T09:59:00.000Z" }]);
    deadRun(SESSION, memberRequestId(SESSION, 1, 1));

    expect(await inbox.pump(CH, AG, ctx)).toBe("retrying");

    const held = await inbox.get(CH, AG);
    expect(held.blocked).toBeNull();
    expect(held.inflight).toMatchObject({ attempts: 1, requestId: memberRequestId(SESSION, 1, 1, 1) });

    expect(await inbox.pump(CH, AG, ctx)).toBe("delivered");
    expect(runtime.submits.at(-1)!.requestId).toBe("flow-member:ars_group:1-1:delivery1");
    
    
    
    expect((await inbox.batchOf(CH, AG, `${memberRequestId(SESSION, 1, 1)}:delivery1`)).map((entry) => entry.messageId)).toEqual(["m1"]);
    expect((await inbox.batchOf(CH, AG, `${memberRequestId(SESSION, 1, 1)}:retry1`)).map((entry) => entry.messageId)).toEqual(["m1"]);
    expect((await inbox.batchOf(CH, AG, memberRequestId(SESSION, 1, 1))).map((entry) => entry.messageId)).toEqual(["m1"]);
  });

  it("每一次重投也被拒绝，到上限才 block，并写明重试次数", async () => {
    const { inbox, turn, deadRun } = await harness();
    const ctx = await turn(SESSION);
    await inbox.enqueue(CH, AG, [{ kind: "user_message", messageId: "m1", text: "问一句", at: "2026-11-23T09:59:00.000Z" }]);
    
    for (let attempt = 0; attempt <= FLOW_UNKNOWN_ATTEMPTS; attempt += 1) deadRun(SESSION, memberRequestId(SESSION, 1, 1, attempt));

    for (let attempt = 0; attempt < FLOW_UNKNOWN_ATTEMPTS; attempt += 1) expect(await inbox.pump(CH, AG, ctx)).toBe("retrying");

    expect(await inbox.pump(CH, AG, ctx)).toBe("blocked");
    const held = await inbox.get(CH, AG);
    expect(held.inflight).toBeNull();
    expect(held.blocked).toMatchObject({ from: 1, through: 1 });
    expect(held.blocked?.reason).toContain(`已重试 ${FLOW_UNKNOWN_ATTEMPTS} 次`);
    
    expect(await inbox.pump(CH, AG, ctx)).toBe("blocked");
  });
});

it("gives pending and automatically accepted handoffs different member instructions", () => {
  const auto = { kind: "handoff_offer", messageId: "handoff_auto_123", origin: "agent", threadId: "t1", index: 1, at: "", text: "已自动交接" } as const;
  const pending = { ...auto, messageId: "handoff_offer_456", threadId: "t2", index: 2, text: "交接待确认" };
  expect(composeMemberTurn([auto])).not.toContain("thread.handoff.accept");
  const mixed = composeMemberTurn([auto, pending]);
  expect(mixed).toContain("对待确认的交接请求");
  expect(mixed).toContain("thread.handoff.accept");
});

it("keeps the user unbothered on a quiet inspection tick with no new evidence", () => {
  const tick = {
    kind: "timer",
    messageId: "wait_abc_heartbeat_1",
    origin: "agent",
    index: 1,
    at: "2026-11-27T06:00:00.000Z",
    text: "巡检到期：事项 t1 没有新结果。",
    quietToUser: true,
    threadId: "t1",
  } as const;
  const text = composeMemberTurn([tick]);
  expect(text).toContain("不要用 flow.post 对用户说话");
  expect(text).toContain("cancel=true");
  expect(text).not.toContain("本轮必须用 flow.post 回复");
  const settled = composeMemberTurn([
    tick,
    { kind: "thread_settled", messageId: "settled_t1", origin: "agent", index: 2, at: tick.at, text: "好了", threadId: "t1" },
  ]);
  expect(settled).toContain("本轮用一次 flow.post 汇报");
  expect(settled).not.toContain("不要用 flow.post 对用户说话");
});








describe("带附件的收件箱投递", () => {
  const ASSET = "asset_0123456789abcdef0123456789abcdef";

  it("文字与图片同批：收件箱正文整段交给 message，附件交给 parts", async () => {
    const { inbox, runtime, turn } = await harness();
    await inbox.enqueue(CH, AG, [
      {
        kind: "user_message",
        messageId: "m1",
        text: "看这张报错截图",
        at: "2026-11-23T09:59:00.000Z",
        attachments: [{ assetId: ASSET, name: "shot.png", mediaType: "image/png", size: 2048 }],
      },
    ]);

    expect(await inbox.pump(CH, AG, await turn(SESSION))).toBe("delivered");

    const submit = runtime.submits.at(-1)!;
    
    expect(submit.parts).toEqual([{ type: "image", assetId: ASSET }]);
    
    expect(submit.message).toContain("以下是本轮收件箱");
    expect(submit.message).toContain("看这张报错截图");
    expect(submit.message).toContain("消息 m1");
    expect(submit.message).toContain("本轮必须用 flow.post 回复");
  });

  it("纯文字消息仍按 message 投递，不带 contentParts", async () => {
    const { inbox, runtime, turn } = await harness();
    await inbox.enqueue(CH, AG, [{ kind: "user_message", messageId: "m1", text: "问一句", at: "2026-11-23T09:59:00.000Z" }]);

    expect(await inbox.pump(CH, AG, await turn(SESSION))).toBe("delivered");

    const submit = runtime.submits.at(-1)!;
    expect(submit.parts).toBeUndefined();
    expect(submit.message).toContain("问一句");
  });
});
