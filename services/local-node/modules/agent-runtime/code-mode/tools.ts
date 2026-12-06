import { getProjectSettings } from "../../../infrastructure/runtime/config/project-settings-store.js";
import * as z from "zod/v4";
import type { RegisteredTool } from "../contracts.js";
import type { ToolRegistry } from "../tool-registry.js";
import type { AgentRuntimeStore } from "../session-store.js";
import type { ProfileService } from "../profile-service.js";
import { profileCanUseTool } from "../tool-mount-policy.js";
import { CODE_CELL_LIMITS, CODE_LIMITS, type CodeResult } from "./contracts.js";
import { codeCells } from "./cells.js";
import { createCodeResultTool } from "./results.js";
import { canComposeTool, codeModeEnabled } from "./policy.js";
import { createCompositionExecutor, response } from "./composition-service.js";
import { rankTools } from "../native-capabilities/search.js";

export function createCodeTools(
  registry: ToolRegistry,
  store: AgentRuntimeStore,
  profiles: ProfileService,
): RegisteredTool[] {
  const eligible = (sessionId: string) => {
    const session = store.getSession(sessionId);
    const profile = profiles.getForSession(session);
    const config = getProjectSettings(session.projectId).codeMode;
    return registry
      .listForSession(sessionId)
      .filter(
        (tool) =>
          profileCanUseTool(profile, tool) &&
          canComposeTool(session, tool, config),
      );
  };
  const waitInput = z
    .object({
      cellId: z.string().min(1).max(64),
      waitMs: z.number().int().min(1).max(CODE_CELL_LIMITS.waitMs).optional(),
    })
    .strict();
  return [
    createCodeResultTool(store),
    {
      id: "code.wait",
      label: "Continue a Code Mode cell",
      category: "read",
      mutability: "read",
      resumeBehavior: "none",
      description: `Continue a program that yielded at its time budget. Returns its final result, or state:"running" when waitMs (max ${CODE_CELL_LIMITS.waitMs}) elapses first; call again with the same cellId. Nothing is replayed and no writes are repeated. A cell expires ${CODE_CELL_LIMITS.ttlMs / 1000} seconds after it started.`,
      inputSchema: waitInput,
      async execute(input) {
        if (!codeModeEnabled(store.getSession(input.sessionId)))
          return response(
            { status: "denied" },
            "Code Mode is disabled. Use direct tools.",
          );
        const args = waitInput.parse(input.args);
        const outcome = await codeCells.wait(
          input.sessionId,
          args.cellId,
          args.waitMs ?? CODE_CELL_LIMITS.waitMs,
        );
        if ("state" in outcome && outcome.state === "running")
          return response(
            {
              ...outcome,
              nextAction: `Call code.wait({cellId:"${args.cellId}"}) again; the program keeps running and nothing is replayed.`,
            },
            `Code Mode cell ${args.cellId} still running after ${outcome.elapsedMs}ms.`,
          );
        const result = outcome as CodeResult;
        return response(
          { ...result, executionId: input.toolCallId, cellId: args.cellId },
          `Code Mode cell ${args.cellId} ${result.status}; ${result.durationMs}ms${result.error ? `: ${result.error}` : ""}`,
        );
      },
    },
    {
      id: "code.tools",
      label: "Code Mode Tools",
      category: "read",
      mutability: "read",
      resumeBehavior: "none",
      description:
        "Discover approved read-only tools for code.run. Search returns a small paged directory; pass toolId to load its input JSON Schema before coding. Direct tool calling remains available.",
      inputSchema: z
        .object({
          query: z.string().max(120).optional(),
          toolId: z.string().max(256).optional(),
          offset: z.number().int().min(0).max(10000).optional(),
        })
        .strict(),
      execute(input) {
        if (!codeModeEnabled(store.getSession(input.sessionId)))
          return response(
            { status: "denied" },
            "Code Mode is disabled. Use direct tools.",
          );
        const {
          query,
          toolId,
          offset = 0,
        } = input.args as { query?: string; toolId?: string; offset?: number };
        const tools = eligible(input.sessionId);
        if (toolId) {
          const tool = tools.find((item) => item.id === toolId);
          if (!tool)
            return response(
              {
                status: "denied",
                error: "Tool is not approved for Code Mode.",
              },
              "Use a tool in code.tools or call it directly.",
            );
          try {
            const schema = tool.inputSchema
              ? z.toJSONSchema(tool.inputSchema, { unrepresentable: "any", io: "input" })
              : { type: "object" };
            if (JSON.stringify(schema).length > 12000)
              throw new Error("Schema too large");
            return response(
              {
                id: tool.id,
                description: tool.description.slice(0, 1000),
                inputSchema: schema,
                usage: `await tools.call(${JSON.stringify(tool.id)}, args)`,
              },
              `Code Mode schema: ${tool.id}`,
            );
          } catch {
            return response(
              {
                status: "unavailable",
                error:
                  "Schema cannot be represented safely. Use the direct tool.",
              },
              `Use ${toolId} directly.`,
            );
          }
        }
        
        const matching = rankTools(tools, query ?? "");
        return response(
          {
            tools: matching.slice(offset, offset + 8).map((tool) => ({
              id: tool.id,
              description: tool.description.slice(0, 240),
            })),
            total: matching.length,
            nextOffset: offset + 8 < matching.length ? offset + 8 : null,
          },
          `Code Mode: ${matching.length} matching read-only tools.`,
        );
      },
    },
    {
      id: "code.run",
      label: "Code Mode compatibility adapter",
      category: "read",
      mutability: "read",
      resumeBehavior: "none",
      description:
        "Run an isolated JavaScript async function body for tool composition with approved reads, file.write, file.edit and file.multi_edit and data processing. Discover IDs/schemas with code.tools, then await tools.call(id, args). Return the exact evidence needed for reasoning. Only the explicit return enters context; above 16 KB it is stored (up to 1 MB) and retrieved by code.result without replay. Promise.all runs approved reads concurrently (up to 4); writes form ordered barriers. Await dependencies explicitly and handle individual failures with try/catch or Promise.allSettled. Up to 32 calls and 15 seconds execution; a busy worker queues for up to 30 seconds before execution. A program that reaches its budget keeps running as a cell: continue it with code.wait({cellId}). A first line `// @code-mode yield_ms=… max_output_bytes=… max_calls=…` may only lower these ceilings. No Node, direct filesystem, network, imports or Shell; shell, process, browser and workflow tools are never composable and are called directly. File writes and patches go through tools.call and retain their permissions. Await ALL calls. Stateless: no automatic replay or approval inside code; use direct tools for approval.",
      inputSchema: z
        .object({ code: z.string().min(1).max(CODE_LIMITS.maxCodeBytes) })
        .strict(),
      execute: createCompositionExecutor(registry, store, profiles),
    },
  ];
}
