








import { SECRET_PLACEHOLDER } from "../../../../../packages/contracts/terminal-session.js";
import type { SlotVault } from "./slot-vault.js";

export interface PlaceholderDeps {
  sessionId: string;
  vault: SlotVault;
}

export interface ResolvePlaceholderOptions {
  
  waitMs?: number;
  signal?: AbortSignal;
}


function placeholderPattern(): RegExp {
  return new RegExp(SECRET_PLACEHOLDER.source, "g");
}


export function findPlaceholders(input: string): string[] {
  if (typeof input !== "string" || input.length === 0) return [];
  const ids: string[] = [];
  const seen = new Set<string>();
  for (const match of input.matchAll(placeholderPattern())) {
    const slotId = match[1];
    if (slotId === undefined || seen.has(slotId)) continue;
    seen.add(slotId);
    ids.push(slotId);
  }
  return ids;
}

export function hasPlaceholders(input: string): boolean {
  return findPlaceholders(input).length > 0;
}







export async function resolvePlaceholders(
  input: string,
  deps: PlaceholderDeps,
  options: ResolvePlaceholderOptions = {},
): Promise<string> {
  if (typeof input !== "string" || input.length === 0) return input;
  const slotIds = findPlaceholders(input);
  if (slotIds.length === 0) return input;
  const waitMs = Math.max(0, options.waitMs ?? 0);
  
  
  const deadline = Date.now() + waitMs;
  const resolved = new Map<string, string>();
  for (const slotId of slotIds) {
    const remaining = waitMs === 0 ? 0 : Math.max(0, deadline - Date.now());
    const result = await deps.vault.waitForAnswer(slotId, deps.sessionId, {
      waitMs: remaining,
      ...(options.signal ? { signal: options.signal } : {}),
    });
    resolved.set(slotId, result.value);
  }
  return input.replace(
    placeholderPattern(),
    (placeholder: string, slotId: string) => resolved.get(slotId) ?? placeholder,
  );
}
