import type { ProviderConnection } from "../../infrastructure/runtime/config/config-types.js";










export const DEFAULT_MAX_REQUEST_BYTES = 8 * 1024 * 1024;

export const MIN_MAX_REQUEST_BYTES = 64 * 1024;
export const MAX_MAX_REQUEST_BYTES = 128 * 1024 * 1024;


const FORMAT_DEFAULTS: Record<string, number> = {
  
  anthropic: 24 * 1024 * 1024,
};

export function resolveMaxRequestBytes(
  connection: Pick<ProviderConnection, "maxRequestBytes"> | undefined,
  apiFormat: string,
): number {
  const configured = connection?.maxRequestBytes;
  if (typeof configured === "number" && Number.isFinite(configured))
    return Math.min(MAX_MAX_REQUEST_BYTES, Math.max(MIN_MAX_REQUEST_BYTES, Math.round(configured)));
  return FORMAT_DEFAULTS[apiFormat] ?? DEFAULT_MAX_REQUEST_BYTES;
}






export function mediaBudgetBytes(maxRequestBytes: number): number {
  return Math.max(0, Math.floor(maxRequestBytes * 0.6));
}
