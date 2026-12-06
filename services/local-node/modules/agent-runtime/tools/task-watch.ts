import * as z from "zod/v4";
import { terminalManager } from "../../../infrastructure/terminals/terminal-manager.js";
import { registerTaskWatch } from "../background-task-registration.js";
import { canRegisterTaskWatch } from "../background-task-watch.js";
import type { RegisteredTool } from "../contracts.js";
import { AgentValidationError } from "../runtime-errors.js";
import { agentRuntimeStore as store } from "../session-store.js";
import { withSessionWorkspaceLock } from "../session-workspace-lock.js";

const argsSchema = z.object({
  processId: z.string().trim().min(1).max(200).optional(),
  nextStep: z.string().trim().min(1).max(1500),
});

export const taskWatchTool: RegisteredTool = {
  id: "task.watch",
  label: "Watch background task",
  category: "task",
  internalGate: "none",
  mutability: "task",
  resumeBehavior: "auto",
  description:
    "Attach or update a durable follow-up for an existing background process owned by this conversation. New background tasks started by bash already watch by default. For an existing process, use its processId and the user's authorized next step. Omit processId to select the only running service or list candidates. Call alone. This parks the turn and resumes it when the process ends.",
  inputSchema: argsSchema,
  async execute(input) {
    const { processId: requestedId, nextStep } = argsSchema.parse(input.args);
    return withSessionWorkspaceLock(input.sessionId, async () => {
      await store.hydrateSessionSummary(input.sessionId, true);
      const session = store.getSession(input.sessionId);
      if (!input.runId || !canRegisterTaskWatch(session, input.runId))
        throw new AgentValidationError(
          "Watching a task requires an active primary conversation.",
        );
      let processId = requestedId;
      if (!processId) {
        const candidates = (
          await terminalManager.listAuthoritative(session.projectId)
        ).filter(
          (item) =>
            item.kind === "service" &&
            item.ownerSessionId === session.id &&
            item.state === "active",
        );
        if (candidates.length !== 1)
          return {
            result: {
              candidates: candidates.map((item) => ({
                processId: item.id,
                title: item.title,
              })),
            },
            displaySummary: candidates.length
              ? "Choose the background task to watch"
              : "No running background task in this conversation",
            artifacts: [],
          };
        processId = candidates[0].id;
      }
      const terminal = await terminalManager.getAuthoritative(
        processId,
        session.projectId,
      );
      if (terminal.kind !== "service" || terminal.ownerSessionId !== session.id)
        throw new AgentValidationError(
          "Choose a background process owned by this conversation.",
        );
      input.abortSignal?.throwIfAborted();
      await registerTaskWatch(session, input.runId, processId, nextStep);
      return {
        result: { processId, state: "watching" },
        displaySummary: `正在跟进 · ${terminal.title}`,
        artifacts: [],
      };
    });
  },
};
