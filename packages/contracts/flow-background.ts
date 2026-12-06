import { z } from "zod";

const backgroundText = (max: number) => z.string().trim().min(1)
  .refine((value) => Array.from(value).length <= max, `最多 ${max} 个字符。`)
  .describe(`最多 ${max} 个字符`);

const entryId = z.string().trim().min(1).max(128);
const expectedRevision = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
const content = z.object({
  title: backgroundText(40),
  gist: backgroundText(80),
  body: backgroundText(1500),
  reviewAfter: z.string().trim().max(64).optional(),
}).strict();

export const flowBackgroundChangeSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("create"), content }).strict(),
  z.object({ kind: z.literal("update"), entryId, expectedRevision, content }).strict(),
  z.object({ kind: z.literal("remove"), entryId, expectedRevision }).strict(),
]);

export const flowBackgroundToolSchemas = {
  "flow.background.list": z.object({
    query: z.string().trim().max(128).optional(),
    offset: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional(),
    limit: z.number().int().min(1).max(40).optional(),
  }).strict(),
  "flow.background.read": z.object({ entryId }).strict(),
  "flow.background.propose": z.object({
    requestId: z.string().trim().min(1).max(128),
    source: z.object({
      seq: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
      messageId: z.string().trim().min(1).max(128),
    }).strict(),
    change: flowBackgroundChangeSchema,
  }).strict(),
};

export function isFlowBackgroundTool(toolId: string): toolId is keyof typeof flowBackgroundToolSchemas {
  return Object.prototype.hasOwnProperty.call(flowBackgroundToolSchemas, toolId);
}
