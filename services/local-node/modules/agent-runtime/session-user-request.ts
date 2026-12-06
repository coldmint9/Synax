import type { AgentSession } from "./contracts.js";
import { hasInput, type RuntimeContentPart } from "./content-parts.js";
import { getSessionUserPrompt } from "./session-metadata.js";


export function resolveSessionUserRequest(
  session: Pick<AgentSession, "prompt" | "sessionMetadata">,
  message: string,
): string {
  const metadata = session.sessionMetadata;
  const userPrompt = getSessionUserPrompt(metadata);
  if (
    metadata?.source === "session-page" &&
    message.trim() === session.prompt.trim() &&
    userPrompt
  ) {
    return userPrompt;
  }
  return message.trim();
}

export function buildSessionUserMessage(input: { content: string }): string {
  return input.content.trim();
}









export function resolveTurnUserMessage(input: {
  message?: string;
  contentParts?: RuntimeContentPart[];
  
  continuation?: string;
  
  sessionPrompt: string;
}): string {
  const typed = input.message?.trim() ?? "";
  if (typed) return typed;
  if (input.continuation) return input.continuation;
  return hasInput(input) ? "" : input.sessionPrompt;
}


export function initialSessionMessageProjection(
  session: Pick<AgentSession, "prompt" | "sessionMetadata">,
): { original: string; content: string } | undefined {
  const metadata = session.sessionMetadata;
  if (metadata?.source !== "session-page") return undefined;
  const original = session.prompt.trim();
  const raw = getSessionUserPrompt(metadata);
  if (!raw || original === raw) return undefined;
  
  if (
    !original.startsWith("## Language Output Directive") ||
    !original.includes("## User Goal")
  )
    return undefined;
  return {
    original,
    content: buildSessionUserMessage({
      content: raw,
    }),
  };
}
