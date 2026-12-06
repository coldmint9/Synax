








import { SECRET_MASK, type SlotVault } from "./slot-vault.js";

export const SECRET_REDACTION_MASK = SECRET_MASK;








export function redact(text: string, values: readonly string[]): string {
  if (typeof text !== "string" || text.length === 0) return text;
  const needles = redactionNeedles(values);
  if (needles.length === 0) return text;
  let output = text;
  for (const needle of needles) {
    if (!output.includes(needle)) continue;
    output = replaceEvery(output, needle);
  }
  return output;
}


export function collectSessionValues(vault: SlotVault, sessionId: string): string[] {
  return vault.values(sessionId);
}


export function redactSessionText(vault: SlotVault, sessionId: string, text: string): string {
  return redact(text, vault.values(sessionId));
}

function redactionNeedles(values: readonly string[]): string[] {
  const unique = new Set<string>();
  for (const value of values) {
    if (typeof value === "string" && value.length > 0) unique.add(value);
  }
  return [...unique].sort((left, right) => right.length - left.length);
}

function replaceEvery(text: string, needle: string): string {
  const parts: string[] = [];
  let cursor = 0;
  for (;;) {
    const found = text.indexOf(needle, cursor);
    if (found < 0) break;
    parts.push(text.slice(cursor, found), SECRET_MASK);
    cursor = found + needle.length;
  }
  parts.push(text.slice(cursor));
  return parts.join("");
}
