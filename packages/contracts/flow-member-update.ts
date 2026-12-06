import { z } from "zod";
import { FLOW_MEMBER_LIMITS } from "./flow.js";

export const flowCapabilitySchema = z.object({
  id: z.string().regex(/^[a-z][a-z0-9-]{1,47}$/, "能力 id 只能是小写字母、数字和连字符"),
  description: z.string().trim().min(1).max(200),
  examples: z.array(z.string().trim().min(1).max(120)).max(8).optional(),
}).strict();

export const memberCapabilitiesSchema = z.array(flowCapabilitySchema).max(12).refine(
  (items) => new Set(items.map(item => item.id)).size === items.length,
  "能力 id 不能重复。",
);

export const memberUpdateSchema = z.object({
  agentId: z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/).optional().describe("目标成员 ID，省略时更新自己。"),
  role: z.string().trim().max(FLOW_MEMBER_LIMITS.role).optional(),
  instructions: z.string().trim().max(FLOW_MEMBER_LIMITS.instructions).optional(),
  capabilities: memberCapabilitiesSchema.nullable().optional().describe("替换协作派工能力。空列表清空能力，null 恢复角色模板。"),
  skillIds: z.array(z.string().trim().min(1).max(128)).max(FLOW_MEMBER_LIMITS.skillIds).optional()
    .describe("替换成员额外加载的技能 ID，空列表清空。"),
}).strict().refine(({ agentId: _id, ...fields }) => Object.values(fields).some(value => value !== undefined), "请指定需要更新的字段。");
