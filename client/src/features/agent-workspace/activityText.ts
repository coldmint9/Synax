import type { Locale } from "../../shared/lib/i18n";

export { hasDisplayableReasoning } from "../../../../services/local-node/modules/agent-runtime/reasoning-display";







export function formatCharCount(length: number): string {
  if (!Number.isFinite(length) || length <= 0) return "0";
  if (length < 1000) return String(length);
  if (length >= 1_000_000) return `${(length / 1_000_000).toFixed(1)}M`;
  if (length < 100_000) return `${(length / 1000).toFixed(1)}k`;
  return `${Math.round(length / 1000)}k`;
}





export function formatDurationMs(ms: number): string | null {
  if (!Number.isFinite(ms) || ms <= 0) return null;
  if (ms < 1000) return `${Math.round(ms)}ms`;
  const seconds = ms / 1000;
  if (seconds < 60) return `${seconds.toFixed(1)}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ${Math.round(seconds % 60)}s`;
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}








export function formatWorkDuration(ms: number, locale: Locale): string | null {
  if (!Number.isFinite(ms) || ms <= 0) return null;
  if (locale !== "zh") return formatDurationMs(ms);
  if (ms < 1000) return `${Math.round(ms)}毫秒`;
  const totalSeconds = Math.round(ms / 1000);
  if (totalSeconds < 60) return `${totalSeconds}秒`;
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  if (minutes < 60) return seconds ? `${minutes}分${seconds}秒` : `${minutes}分钟`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest ? `${hours}小时${rest}分` : `${hours}小时`;
}





export function activityPreview(content: string, max = 90): string {
  const firstLine =
    content
      .split("\n")
      .find((line) => line.trim() !== "")
      ?.replace(/\s+/g, " ")
      .trim() ?? "";
  if (firstLine.length <= max) return firstLine;
  return `${firstLine.slice(0, max - 1)}…`;
}









export function latestActivityPreview(content: string, max = 90): string {
  const lines = content
    .split("\n")
    .map((line) => line.replace(/\s+/g, " ").trim())
    .filter((line) => line !== "");
  const latest = lines[lines.length - 1] ?? "";
  if (latest.length <= max) return latest;
  const tail = latest.slice(-max);
  
  const boundary = tail.search(/\s/);
  return `…${boundary > 0 && boundary < 12 ? tail.slice(boundary + 1) : tail}`;
}










export function latestThinkingIndex(
  items: readonly { type: string }[],
): number {
  let latest = -1;
  for (let index = 0; index < items.length; index += 1) {
    if (items[index].type === "thinking") latest = index;
  }
  return latest;
}







const THINKING_BANNER_MAX_CHARS = 120;








export function thinkingBannerPhrases(content: string): string[] | null {
  const trimmed = content.trim();
  if (!trimmed) return null;

  const phrases: string[] = [];
  let cursor = 0;
  while (cursor < trimmed.length) {
    while (/\s/.test(trimmed[cursor] ?? "")) cursor += 1;
    if (cursor >= trimmed.length) break;
    if (!trimmed.startsWith("**", cursor)) return null;
    cursor += 2;

    const closing = trimmed.indexOf("**", cursor);
    let rawPhrase = trimmed.slice(cursor, closing < 0 ? undefined : closing);
    
    if (closing < 0 && rawPhrase.endsWith("*"))
      rawPhrase = rawPhrase.slice(0, -1);
    const phrase = rawPhrase.trim();
    if (
      !phrase ||
      phrase.includes("*") ||
      phrase.length > THINKING_BANNER_MAX_CHARS
    )
      return null;
    phrases.push(phrase);

    if (closing < 0) break;
    cursor = closing + 2;
  }

  return phrases.length > 0 ? phrases : null;
}


export function thinkingBannerPhrase(content: string): string | null {
  const phrases = thinkingBannerPhrases(content);
  return phrases ? (phrases[phrases.length - 1] ?? null) : null;
}









export const ACTIVITY_BODY_LIMIT = 8000;

export function tailForDisplay(
  content: string,
  limit: number = ACTIVITY_BODY_LIMIT,
): { text: string; hidden: number } {
  if (content.length <= limit) return { text: content, hidden: 0 };
  return { text: content.slice(-limit), hidden: content.length - limit };
}
