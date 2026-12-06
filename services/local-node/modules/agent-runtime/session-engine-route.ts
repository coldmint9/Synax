import type { RuntimeContentPart } from "./content-parts.js";
import { resolveSessionBackend } from "./backends/backend-binding.js";
import { profileService } from "./profile-service.js";
import { sessionEngineEnabled } from "./session-engine-lifecycle.js";
import { agentRuntimeStore } from "./session-store.js";
import { AgentRuntimeError } from "./runtime-errors.js";

export interface SessionEngineTurnOptions {
  
  queued?: unknown;
  
  mode?: string;
}









export async function assertSessionEngineTurn(
  sessionId: string,
  _input: { message?: string; contentParts?: RuntimeContentPart[] } | undefined,
  _options: SessionEngineTurnOptions = {},
): Promise<void> {
  if (!(await sessionEngineEnabled()))
    throw new AgentRuntimeError(
      "The local runtime is not ready to execute this turn. Restart the app and try again.",
      "SESSION_ENGINE_UNAVAILABLE",
      503,
    );
  let session;
  try {
    session = agentRuntimeStore.getSession(sessionId);
  } catch {
    return;
  }
  if (profileService.getForSession(session).executionHost === "embedded")
    throw new AgentRuntimeError(
      "This session requires recovery through its owning host.",
      "EMBEDDED_HOST_REQUIRED",
      409,
    );
  try {
    if (resolveSessionBackend(sessionId).id !== "native")
      throw new AgentRuntimeError(
        "External CLI and ACP engines have been removed. Start a native Synax session.",
        "ENGINE_REMOVED",
        400,
      );
  } catch (error) {
    if (error instanceof AgentRuntimeError) throw error;
  }
}
