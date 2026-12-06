import { z } from "zod";


export const flowScheduleSchema = z.object({
  sourceMessageId: z.string().min(1).max(128),
  slot: z.number().int().min(1).max(32).default(1),
  mode: z.enum(["remind", "execute"]).optional(),
  instruction: z.string().trim().min(1).max(2000),
  at: z.string().datetime({ offset: true }),
  repeat: z.enum(["daily", "weekly"]).optional(),
  intervalSec: z.number().int().min(30).max(31_536_000).optional(),
}).strict().refine((value) => !(value.repeat && value.intervalSec), "请选择日历周期或间隔秒数。");
