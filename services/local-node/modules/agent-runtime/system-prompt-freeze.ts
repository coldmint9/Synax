import { createHash } from "node:crypto";
import type { AgentRuntimeStore } from "./session-store.js";



const FREEZE_VERSION = 6;









export interface SystemPromptInputs {
  profileId: string;
  locale: string | null;
  permissionTier?: string | null;
  permissionRules: unknown;
  availableToolIds: readonly string[];
  sections: Record<string, string | null | undefined>;
}

interface StoredFreeze {
  version: number;
  signature: string;
}

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return ["array", value.map(canonical)];
  if (!value || typeof value !== "object") return value;
  return [
    "object",
    Object.entries(value as Record<string, unknown>)
      .filter(([, item]) => item !== undefined)
      .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
      .map(([key, item]) => [key, canonical(item)]),
  ];
}


export function systemPromptSignature(inputs: SystemPromptInputs): string {
  
  const normalized = {
    ...inputs,
    availableToolIds: [...inputs.availableToolIds].sort(),
    version: FREEZE_VERSION,
  };
  return createHash("sha256")
    .update(JSON.stringify(canonical(normalized)))
    .digest("hex");
}










export function freezeSystemPrompt(
  store: AgentRuntimeStore,
  sessionId: string,
  inputs: SystemPromptInputs,
  compose: () => string,
): string {
  const signature = systemPromptSignature(inputs);
  const metadata = store.getSession(sessionId).sessionMetadata ?? {};
  const stored = metadata.systemPromptFreeze as StoredFreeze | undefined;
  const frozen = metadata.latestSystemPrompt;
  if (
    stored?.version === FREEZE_VERSION &&
    stored.signature === signature &&
    typeof frozen === "string" &&
    frozen.length > 0
  )
    return frozen;
  const text = compose();
  store.updateSessionMetadata(sessionId, {
    latestSystemPrompt: text,
    systemPromptFreeze: { version: FREEZE_VERSION, signature },
  });
  return text;
}
