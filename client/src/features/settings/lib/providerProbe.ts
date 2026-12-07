import type { ApiProviderDraft } from "./providerPresets";

/**
 * What one real request against a saved provider connection established.
 * `signature` records the connection that was measured.
 */
export type ProviderProbe =
  | { status: "checking"; signature: string }
  | { status: "ok"; signature: string; latencyMs: number }
  | { status: "failed"; signature: string; error: string };

/** Everything a probe request is built from; the stored key shows through its mask. */
export function probeSignature(draft: ApiProviderDraft): string {
  return JSON.stringify([draft.format, draft.baseUrl, draft.model, draft.apiKeyMasked]);
}

/**
 * The probe that describes `draft` right now. A saved edit changes the
 * signature, so the provider reads as untested until it is probed again.
 */
export function probeFor(
  draft: ApiProviderDraft,
  probes: Record<string, ProviderProbe>,
): ProviderProbe | undefined {
  const probe = probes[draft.id];
  return probe?.signature === probeSignature(draft) ? probe : undefined;
}
