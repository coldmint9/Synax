import { Hono } from "hono";
import { streamSSE } from "hono/streaming";
import * as z from "zod/v4";
import { backendIdSchema } from "../../../modules/agent-runtime/backends/backend-contracts.js";
import { MAX_OPTIMIZATION_INPUT_CHARS, optimizeInput } from "../../../modules/agent-runtime/input-optimization.js";
import { draftInputCapabilities, sessionInputCapabilities } from "../../../modules/agent-runtime/media-capabilities.js";
import { readJson, runtimeError, validationError, runtimeRoute } from "./shared.js";

const routes = new Hono();

const inputOptimizationSchema = z
  .object({
    projectId: z.string().trim().min(1).max(256),
    text: z
      .string()
      .min(1)
      .max(MAX_OPTIMIZATION_INPUT_CHARS)
      .refine((text) => Boolean(text.trim())),
    model: z.string().trim().min(1).max(512).optional(),
    backendId: backendIdSchema.optional(),
  })
  .strict();
routes.post("/input/optimize", async (c) => {
  const body = await readJson(c);
  if (!body.ok) return c.json({ error: body.error }, 400);
  const parsed = inputOptimizationSchema.safeParse(body.data);
  if (!parsed.success) return validationError(c, parsed.error);
  if (c.req.header("accept")?.includes("text/event-stream")) {
    return streamSSE(c, async (stream) => {
      const controller = new AbortController();
      stream.onAbort(() => controller.abort());
      const signal = AbortSignal.any([controller.signal, c.req.raw.signal]);
      try {
        const result = await optimizeInput(
          parsed.data,
          signal,
          async (text) => {
            await stream.writeSSE({
              event: "delta",
              data: JSON.stringify({ text }),
            });
          },
        );
        await stream.writeSSE({
          event: "result",
          data: JSON.stringify(result),
        });
      } catch (error) {
        if (!signal.aborted) {
          await stream.writeSSE({
            event: "error",
            data: JSON.stringify({
              error: error instanceof Error ? error.message : String(error),
            }),
          });
        }
      }
    });
  }
  try {
    return c.json(await optimizeInput(parsed.data, c.req.raw.signal));
  } catch (error) {
    return runtimeError(c, error);
  }
});
runtimeRoute(routes, "GET", "/sessions/:sessionId/input-capabilities", async (c) => {
  return c.json(
    await sessionInputCapabilities(
      c.req.param("sessionId"),
      c.req.query("model"),
    ),
  );
});
routes.get("/input-capabilities", async (c) => {
  const parsed = z
    .object({
      projectId: z.string().min(1),
      backendId: backendIdSchema.default("native"),
      model: z.string().optional(),
    })
    .safeParse(Object.fromEntries(new URL(c.req.url).searchParams));
  if (!parsed.success) return validationError(c, parsed.error);
  try {
    return c.json(
      await draftInputCapabilities(
        parsed.data.projectId,
        parsed.data.backendId,
        parsed.data.model,
      ),
    );
  } catch (error) {
    return runtimeError(c, error);
  }
});


export const inputRoutes = routes;
