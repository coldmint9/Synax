import type { EnqueueInputRequest } from "./input-queue-service.js";
import { hasInput } from "./content-parts.js";
import { AgentValidationError } from "./runtime-errors.js";
import { bridgeEngineParts } from "./engine-media-bridge.js";
import { bindAssets } from "./media-assets.js";
import { validateInputMedia } from "./media-capabilities.js";
import { agentRuntimeStore } from "./session-store.js";
import { runtimeSessionControl } from "./sidecar/runtime-session-control.js";
import { prepareTurnReferences } from "./turn-references.js";

/** A new tool selection needs a fresh run with its own declared tool set. */
export async function guideActiveRun(sessionId: string, runId: string, requestId: string, input: EnqueueInputRequest) {
  if (input.messageSource === "system_injection" || input.references?.some(ref => ref.kind !== "file")) return false;
  if (!hasInput(input)) throw new AgentValidationError("Input is empty.");
  const refs = prepareTurnReferences(sessionId, input.references);
  let contentParts = input.contentParts;
  if (contentParts?.some(part => part.type !== "text")) {
    const { projectId } = agentRuntimeStore.getSession(sessionId);
    await validateInputMedia(sessionId, input);
    await bindAssets(sessionId, contentParts, projectId);
    contentParts = bridgeEngineParts(contentParts, projectId);
  }
  return runtimeSessionControl.deliverRunInput({
    sessionId, runId, requestId, wakeOnFinish: true, message: refs?.content ?? "",
    userInput: { message: input.message, messageSource: "user", contentParts, references: refs?.references },
  });
}
