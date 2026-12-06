import { t, type Locale } from "./i18n";










const TRUNCATED_STREAM_PATTERNS = [
  /error decoding response body/i,
  /incomplete message/i,
  /unexpected end of (?:stream|file)/i,
  /connection closed before message completed/i,
  /the reply ended before the provider ended it/i,
];


export function isTruncatedStreamFailure(reason: unknown): boolean {
  const text = typeof reason === "string" ? reason : "";
  if (!text.trim()) return false;
  return TRUNCATED_STREAM_PATTERNS.some((pattern) => pattern.test(text));
}






export function describeRunFailure(
  reason: string | null | undefined,
  locale: Locale,
): string | null {
  const text = reason?.trim();
  if (!text) return null;
  return isTruncatedStreamFailure(text) ? t(locale, "runFailureStreamTruncated") : text;
}
