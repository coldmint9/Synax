import { beforeEach, describe, expect, it } from "vitest";
import { FLOW_BUILTIN_MEMBER_AGENT_ID, FLOW_BUILTIN_MEMBER_NAME } from "../../../../../packages/contracts/flow.js";
import { FlowChannelService } from "../channel-service.js";
import { FlowSignalBus } from "../flow-signals.js";
import { FLOW_BUILTIN_MEMBER_CONFIG, FlowBuiltinMemberService } from "../member-builtin-service.js";
import { MemoryFlowLedger } from "../memory-ledger.js";

const PROJECT = "p1";
let ledger: MemoryFlowLedger;
let channels: FlowChannelService;
let workspace: string | null;
let builtin: FlowBuiltinMemberService;

beforeEach(() => {
  ledger = new MemoryFlowLedger();
  let channel = 0;
  channels = new FlowChannelService({ ledger, signals: new FlowSignalBus(), newChannelId: () => `ch${++channel}` });
  workspace = PROJECT;
  builtin = new FlowBuiltinMemberService({ channels: () => channels, workspaceProjectId: () => workspace });
});

describe("builtin member", () => {
  it("seeds Flow 助手 with a direct chat, configured as Flow's default employee", async () => {
    const member = await builtin.ensure();

    expect(member).toMatchObject({
      agentId: FLOW_BUILTIN_MEMBER_AGENT_ID,
      name: FLOW_BUILTIN_MEMBER_NAME,
      permissionTier: "unrestricted",
      mode: "auto",
      builtin: true,
      role: "统筹",
    });
    const list = await channels.listChannels();
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ kind: "direct", name: FLOW_BUILTIN_MEMBER_NAME, projectId: PROJECT, memberCap: 1 });
    expect(await channels.members(list[0]!.id)).toEqual([member]);
  });

  it("does nothing the second time: one employee, one direct chat", async () => {
    const first = await builtin.ensure();
    const second = await builtin.ensure();
    expect(second?.agentId).toBe(first?.agentId);
    expect(await channels.listChannels()).toHaveLength(1);
  });

  it("creates a single Flow 助手 under concurrent first reads", async () => {
    const found = await Promise.all([builtin.ensure(), builtin.ensure(), builtin.ensure()]);
    expect(new Set(found.map((member) => member?.agentId))).toEqual(new Set([FLOW_BUILTIN_MEMBER_AGENT_ID]));
    expect(await channels.listChannels()).toHaveLength(1);
  });

  it("seeds Flow 助手 before any workspace exists, with no default workspace", async () => {
    workspace = null;
    expect((await builtin.ensure())?.agentId).toBe(FLOW_BUILTIN_MEMBER_AGENT_ID);
    const list = await channels.listChannels();
    expect(list).toHaveLength(1);
    
    expect(list[0]).toMatchObject({ kind: "direct", projectId: "" });

    
    workspace = PROJECT;
    expect((await builtin.ensure())?.agentId).toBe(FLOW_BUILTIN_MEMBER_AGENT_ID);
    expect(await channels.listChannels()).toHaveLength(1);
  });

  it("recognises Flow 助手 already sitting in a group instead of seeding another copy", async () => {
    const group = await channels.createChannel({
      kind: "container",
      name: "主线",
      projectId: PROJECT,
      members: [{ agentId: FLOW_BUILTIN_MEMBER_AGENT_ID, ...FLOW_BUILTIN_MEMBER_CONFIG }],
    });

    const member = await builtin.ensure();
    expect(member?.agentId).toBe(FLOW_BUILTIN_MEMBER_AGENT_ID);
    expect(await channels.listChannels()).toEqual([group]);
  });
});
