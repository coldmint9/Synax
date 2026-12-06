import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  FLOW_BUILTIN_MEMBER_AGENT_ID,
  FLOW_BUILTIN_MEMBER_NAME,
  FLOW_MEMBER_SHAPES,
  type FlowMemberConfig,
  type FlowThread,
} from "../../../../../packages/contracts/flow.js";
import { FlowChannelService, flowThreadMetaKey } from "../channel-service.js";
import { FlowSignalBus } from "../flow-signals.js";
import { FLOW_BUILTIN_MEMBER_CONFIG, FlowBuiltinMemberService } from "../member-builtin-service.js";
import { FlowMemberDirectoryService } from "../member-directory-service.js";
import { MemoryFlowLedger } from "../memory-ledger.js";

const PROJECT = "p1";
const che: FlowMemberConfig = { name: "阿澈", role: "前端", hue: 262, instructions: "组件不超过 300 行" };
let ledger: MemoryFlowLedger;
let channels: FlowChannelService;
let directory: FlowMemberDirectoryService;

function thread(id: string, channelId: string, owner: string, status: FlowThread["status"]): FlowThread {
  return {
    id, channelId, projectId: PROJECT, ownerAgentId: owner, rootSessionId: `s_${id}`, title: `事项 ${id}`, brief: "",
    status, revision: 1, createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z",
  };
}

beforeEach(() => {
  ledger = new MemoryFlowLedger();
  let channel = 0;
  let agent = 0;
  channels = new FlowChannelService({ ledger, signals: new FlowSignalBus(), newChannelId: () => `ch${++channel}` });
  directory = new FlowMemberDirectoryService({ channels: () => channels, newAgentId: () => `ag_${++agent}` });
});

describe("member directory", () => {
  it("creates an employee together with their direct chat, which is the contact", async () => {
    const { member, channel } = await directory.create({ config: che, projectId: PROJECT });
    expect(member).toMatchObject({ agentId: "ag_1", name: "阿澈", role: "前端", permissionTier: "unrestricted" });
    expect(channel).toMatchObject({ kind: "direct", name: "阿澈", memberCap: 1, projectId: PROJECT });
    expect(await directory.list()).toEqual([
      expect.objectContaining({ member: expect.objectContaining({ agentId: "ag_1" }), directChannelId: channel.id }),
    ]);
  });

  it("creates an employee with no default workspace when no workspace was given", async () => {
    
    
    const { member, channel } = await directory.create({ config: che });
    expect(channel).toMatchObject({ kind: "direct", name: "阿澈", projectId: "" });
    expect(await directory.list()).toEqual([
      expect.objectContaining({ member: expect.objectContaining({ agentId: member.agentId }), directChannelId: channel.id }),
    ]);
  });

  it("assigns a shape on creation, preserves a chosen shape and keeps it through a role edit", async () => {
    const random = vi.spyOn(Math, "random").mockReturnValue(0.95);
    try {
      const { member } = await directory.create({ config: che, projectId: PROJECT });
      expect(member.shape).toBe("bean");
      random.mockReturnValue(0.15);
      const next = await directory.create({ config: che, projectId: PROJECT });
      expect(next.member.shape).toBe("clover");
      expect((await directory.patch(member.agentId, { role: "验收" })).shape).toBe("bean");
      const custom = await directory.create({ config: { ...che, shape: "circle" }, projectId: PROJECT });
      expect(custom.member.shape).toBe("circle");
    } finally {
      random.mockRestore();
    }
  });

  it("resumes recruitment after a write succeeds but its reply is lost", async () => {
    const creator = { ...che, agentId: "organizer", permissionTier: "auto" as const, joinedSeq: 0 };
    const batch = { batchId: "helpers", members: ["甲", "乙", "丙"].map(name => ({ name, role: "测试" })) };
    const read = channels.members.bind(channels);
    const fault = vi.spyOn(channels, "members").mockImplementationOnce(read).mockRejectedValueOnce(new Error("lost reply"));
    await expect(directory.recruit(PROJECT, creator, batch)).rejects.toThrow("lost reply");
    expect(await channels.listChannels()).toHaveLength(2);
    fault.mockRestore();

    const result = await directory.recruit(PROJECT, creator, batch);
    expect(result.members.map(member => member.name)).toEqual(["甲", "乙", "丙"]);
    expect(await channels.listChannels()).toHaveLength(3);
    const shapes = (await directory.list()).map(entry => entry.member.shape);
    expect(shapes.every(shape => shape !== undefined && FLOW_MEMBER_SHAPES.includes(shape))).toBe(true);
    expect(new Set(shapes).size).toBeGreaterThan(1);
    await directory.recruit(PROJECT, creator, batch);
    expect((await directory.list()).map(entry => entry.member.shape)).toEqual(shapes);
    for (const { directChannelId, agentId } of result.members) {
      expect(await channels.members(directChannelId)).toMatchObject([{ agentId, permissionTier: "auto" }]);
    }
  });

  it("joins a group with the stored configuration and lists every channel once per employee", async () => {
    const { member } = await directory.create({ config: che, projectId: PROJECT });
    const group = await directory.createChannel({
      kind: "container", name: "主线", projectId: PROJECT,
      members: [{ agentId: member.agentId, name: "旧名字", role: "后端", hue: 1 }],
    });
    expect((await channels.members(group.id))[0]).toMatchObject({ name: "阿澈", role: "前端", instructions: "组件不超过 300 行" });
    const [entry] = await directory.list();
    expect(entry!.channels.map((c) => c.kind).sort()).toEqual(["container", "direct"]);
  });

  it("writes one edit into every channel and renames the direct chat", async () => {
    const { member, channel: direct } = await directory.create({ config: che, projectId: PROJECT });
    const group = await channels.createChannel({ kind: "container", name: "主线", projectId: PROJECT });
    await directory.join(group.id, member.agentId);

    const saved = await directory.update(member.agentId, { ...che, name: "阿澈澈", model: "openai/gpt-5" });

    expect(saved).toMatchObject({ name: "阿澈澈", model: "openai/gpt-5" });
    for (const id of [direct.id, group.id])
      expect((await channels.members(id))[0]).toMatchObject({ name: "阿澈澈", model: "openai/gpt-5" });
    expect((await channels.channel(direct.id)).name).toBe("阿澈澈");
    expect((await channels.channel(group.id)).name).toBe("主线");
  });

  it("keeps the channel-scoped write in step with every other copy", async () => {
    const { member, channel: direct } = await directory.create({ config: che, projectId: PROJECT });
    const group = await channels.createChannel({ kind: "container", name: "主线", projectId: PROJECT });
    await directory.put(group.id, member.agentId, { ...che, permissionTier: "auto" });
    expect((await channels.members(direct.id))[0]?.permissionTier).toBe("auto");
    expect((await channels.members(group.id))[0]?.permissionTier).toBe("auto");
  });

  it("opens the direct chat of an employee who only exists in a group, once", async () => {
    const group = await channels.createChannel({
      kind: "container", name: "主线", projectId: PROJECT, members: [{ agentId: "legacy", ...che }],
    });
    const first = await directory.openDirect("legacy", PROJECT);
    const again = await directory.openDirect("legacy", PROJECT);
    expect(first.kind).toBe("direct");
    expect(again.id).toBe(first.id);
    expect(first.id).not.toBe(group.id);
    expect((await directory.list())[0]?.directChannelId).toBe(first.id);
  });

  it("deletes an employee everywhere, but not while a thread of theirs is in flight", async () => {
    const { member, channel: direct } = await directory.create({ config: che, projectId: PROJECT });
    const group = await channels.createChannel({ kind: "container", name: "主线", projectId: PROJECT });
    await directory.join(group.id, member.agentId);
    await ledger.putMeta(group.id, flowThreadMetaKey("t1"), thread("t1", group.id, member.agentId, "running"), 0);

    await expect(directory.remove(member.agentId)).rejects.toThrow(/主线.*事项 t1/);
    expect(await channels.members(direct.id)).toHaveLength(1);

    await ledger.putMeta(group.id, flowThreadMetaKey("t1"), thread("t1", group.id, member.agentId, "completed"), 1);
    expect(await directory.remove(member.agentId)).toEqual({ removed: member.agentId });
    expect(await channels.members(group.id)).toEqual([]);
    await expect(channels.channel(direct.id)).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(await directory.list()).toEqual([]);
  });

  it("answers NOT_FOUND for an employee no channel holds", async () => {
    await expect(directory.update("nobody", che)).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(directory.openDirect("nobody", PROJECT)).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
});

describe("builtin member Flow 助手", () => {
  let workspace: string | null;
  let deleted = false;
  const deletion = { recorded: async () => deleted, record: async () => { deleted = true; } };

  beforeEach(() => {
    workspace = PROJECT;
    deleted = false;
    let agent = 0;
    const builtin = new FlowBuiltinMemberService({ channels: () => channels, workspaceProjectId: () => workspace, deletion });
    directory = new FlowMemberDirectoryService({ channels: () => channels, newAgentId: () => `ag_${++agent}`, builtin });
  });

  it("appears on the first read and stays one employee on every later read", async () => {
    const first = await directory.list();
    const again = await directory.list();

    expect(again).toHaveLength(1);
    expect(first).toEqual(again);
    const [entry] = again;
    expect(entry!.member).toMatchObject({
      agentId: FLOW_BUILTIN_MEMBER_AGENT_ID,
      name: FLOW_BUILTIN_MEMBER_NAME,
      permissionTier: "unrestricted",
      mode: "auto",
      builtin: true,
      role: "统筹",
    });
    expect(entry!.directChannelId).toBeDefined();
    expect(entry!.channels).toEqual([{ channelId: entry!.directChannelId, name: FLOW_BUILTIN_MEMBER_NAME, kind: "direct" }]);
    expect(await channels.listChannels()).toHaveLength(1);
  });

  it("is listed first, ahead of employees whose names sort earlier", async () => {
    await directory.create({ config: { name: "丁一", role: "测试", hue: 24 }, projectId: PROJECT });
    await directory.create({ config: che, projectId: PROJECT });
    await directory.create({ config: { name: "老砚", role: "后端", hue: 168 }, projectId: PROJECT });

    
    expect((await directory.list()).map((entry) => entry.member.name)).toEqual([FLOW_BUILTIN_MEMBER_NAME, "丁一", "老砚", "阿澈"]);
  });

  it("deletes the renamed builtin and remembers deletion across directory restarts", async () => {
    await directory.list();
    const renamed = await directory.update(FLOW_BUILTIN_MEMBER_AGENT_ID, { ...FLOW_BUILTIN_MEMBER_CONFIG, name: "小云" });
    expect(renamed).toMatchObject({ name: "小云", builtin: true, mode: "auto", permissionTier: "unrestricted" });

    await directory.remove(FLOW_BUILTIN_MEMBER_AGENT_ID);
    expect(await directory.list()).toEqual([]);
    const builtin = new FlowBuiltinMemberService({ channels: () => channels, workspaceProjectId: () => workspace, deletion });
    expect(await builtin.ensure()).toBeNull();
    expect(await channels.listChannels()).toHaveLength(0);
  });

  it("is seeded before any workspace exists, and keeps that one direct chat once one arrives", async () => {
    workspace = null;
    const [seeded] = await directory.list();
    expect(seeded!.member).toMatchObject({ agentId: FLOW_BUILTIN_MEMBER_AGENT_ID, builtin: true });
    const [only] = await channels.listChannels();
    expect(only).toMatchObject({ kind: "direct", projectId: "" });

    workspace = PROJECT;
    const [entry] = await directory.list();
    expect(entry!.member).toMatchObject({ agentId: FLOW_BUILTIN_MEMBER_AGENT_ID, builtin: true });
    expect(await channels.listChannels()).toHaveLength(1);
  });

  it("can leave a channel too", async () => {
    const [entry] = await directory.list();
    await channels.removeMember(entry!.directChannelId!, FLOW_BUILTIN_MEMBER_AGENT_ID);
    expect(await channels.members(entry!.directChannelId!)).toEqual([]);
  });
});
