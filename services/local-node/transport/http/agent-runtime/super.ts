import { Hono } from "hono";
import * as z from "zod/v4";
import { getSuperCodingService } from "../../../composition/super-coding.js";
import { SUPER_MAX_MESSAGE_CHARS } from "../../../../../packages/contracts/super-coding.js";
import { readJson, runtimeError, validationError, runtimeRoute } from "./shared.js";

const routes = new Hono();

const superCommandSchema = z.union([
  z
    .object({
      kind: z.literal("node.message"),
      nodeId: z.string().min(1),
      text: z.string().trim().min(1).max(SUPER_MAX_MESSAGE_CHARS),
      runId: z.string().min(1).optional(),
    })
    .strict(),
  z
    .object({
      kind: z.literal("graph.close"),
      runId: z.string().min(1).optional(),
    })
    .strict(),
  z
    .object({
      kind: z.literal("graph.stop"),
      runId: z.string().min(1).optional(),
    })
    .strict(),
  z
    .object({
      kind: z.literal("graph.clear"),
      runId: z.string().min(1).optional(),
    })
    .strict(),
]);

runtimeRoute(routes, "GET", "/sessions/:sessionId/super", async (c) => {
  const sessionId = c.req.param("sessionId");
  const runId = c.req.query("runId") || undefined;
  const service = getSuperCodingService();
  const runs = await service.listRuns(sessionId);
  const graph = runId
    ? (runs.find((run) => run.id === runId) ?? null)
    : await service.getGraph(sessionId);
  return c.json({ graph, runs });
});

runtimeRoute(routes, "GET", "/sessions/:sessionId/super/channels/:nodeId/messages", async (c) => {
  const service = getSuperCodingService();
  const runId = c.req.query("runId") || undefined;
  const runs = await service.listRuns(c.req.param("sessionId"));
  const graph = runId
    ? runs.find((run) => run.id === runId)
    : runs.find((run) =>
        run.nodes.some((item) => item.id === c.req.param("nodeId")),
      );
  const node = graph?.nodes.find(
    (item) => item.id === c.req.param("nodeId"),
  );
  if (!node) return c.json({ error: "Node not found." }, 404);
  return c.json({ items: node.messageLog ?? [] });
});

routes.post("/sessions/:sessionId/super/commands", async (c) => {
  const body = await readJson(c);
  if (!body.ok) return c.json({ error: body.error }, 400);
  const parsed = superCommandSchema.safeParse(body.data);
  if (!parsed.success) return validationError(c, parsed.error);
  const sessionId = c.req.param("sessionId");
  const service = getSuperCodingService();
  try {
    const command = parsed.data;
    if (command.kind === "node.message")
      return c.json(
        await service.message({
          sessionId,
          nodeId: command.nodeId,
          from: "user",
          text: command.text,
          runId: command.runId,
        }),
      );
    if (command.kind === "graph.close") {
      const closed = await service.close({ sessionId, runId: command.runId });
      if (!closed.ok) return c.json(closed);
      const advanced = await service.advance(
        sessionId,
        closed.graph?.id ?? command.runId,
      );
      return c.json({ ...closed, graph: advanced.graph ?? closed.graph });
    }
    if (command.kind === "graph.clear")
      return c.json(await service.clear({ sessionId, runId: command.runId }));
    return c.json(await service.stop({ sessionId, runId: command.runId }));
  } catch (error) {
    return runtimeError(c, error);
  }
});

export const superRoutes = routes;
