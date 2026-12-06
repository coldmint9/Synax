import { z } from "zod";
import { FLOW_MEMBER_LIMITS } from "./flow.js";

export const recruitMembersSchema = z.object({
  batchId: z.string().trim().min(1).max(128).describe("本批的唯一标识，重试时沿用。"),
  members: z.array(z.object({
    name: z.string().trim().min(1).max(FLOW_MEMBER_LIMITS.name),
    role: z.string().trim().min(1).max(FLOW_MEMBER_LIMITS.role),
    instructions: z.string().trim().min(1).max(FLOW_MEMBER_LIMITS.instructions).optional(),
  }).strict()).min(1).max(16),
}).strict();

export type FlowRecruitMembers = z.infer<typeof recruitMembersSchema>;
