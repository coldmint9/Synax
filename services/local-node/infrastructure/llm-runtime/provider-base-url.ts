











import type { ApiFormat } from "../runtime/config/config-types.js";

const VERSION_SEGMENT = /(^|\/)v1(\/|$)/i;

export function normalizeProviderBaseUrl(
  baseUrl: string | undefined,
  format: ApiFormat | undefined,
): string | undefined {
  if (!baseUrl) return baseUrl;
  const trimmed = baseUrl.trim().replace(/\/+$/, "");
  if (!trimmed || format === "jev") return trimmed || baseUrl;

  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    
    return trimmed;
  }
  if (VERSION_SEGMENT.test(url.pathname)) return trimmed;

  const path = `${url.pathname.replace(/\/+$/, "")}/v1`;
  return `${url.origin}${path}${url.search}`;
}
