import { z } from "zod";

const text = z.string().trim().min(1).max(4000);

export const flowClarificationInputSchema = z
  .object({
    goal: text,
    problem: text,
    assumptions: z.array(text).max(20).optional(),
    uncertainties: z.array(text).max(20).optional(),
    reframeTerms: z
      .array(
        z.object({
          term: text,
          meaning: text,
          source: z.string().trim().min(1).max(500).optional(),
        }),
      )
      .max(12)
      .optional(),
    sharpenedPrompt: z.string().trim().min(1).max(8000).optional(),
    acceptanceCriteria: z.array(text).max(20).optional(),
    confirmReason: z.enum(["preference", "irreversible", "ambiguous-problems"]).optional(),
    candidateProblems: z
      .array(z.object({ term: text, sign: text }))
      .max(5)
      .optional(),
  })
  .strict();

export type FlowClarificationInput = z.infer<typeof flowClarificationInputSchema>;
