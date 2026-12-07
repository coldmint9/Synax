import { describe, expect, it } from "vitest";
import { createCustomDraft, type ApiProviderDraft } from "../providerPresets";
import { probeFor, probeSignature, type ProviderProbe } from "../providerProbe";

function configured(): ApiProviderDraft {
  return {
    ...createCustomDraft([]),
    id: "custom-api:1",
    baseUrl: "https://api.example.com/v1",
    apiKeyMasked: "sk-1****2345",
    model: "model-a",
    models: ["model-a"],
  };
}

describe("provider connectivity probe", () => {
  it("follows everything the probe request is built from", () => {
    const base = probeSignature(configured());
    for (const change of [
      { format: "anthropic" as const },
      { baseUrl: "https://relay.example.com/v1" },
      { model: "model-b" },
      { apiKeyMasked: "sk-9****8765" },
    ]) {
      expect(probeSignature({ ...configured(), ...change })).not.toBe(base);
    }
    // Picker candidates and discovery progress never reach the provider.
    expect(
      probeSignature({
        ...configured(),
        modelOptions: ["model-a", "candidate"],
        discoveringModels: true,
      }),
    ).toBe(base);
  });

  it("describes a provider only while its connection is the one that was measured", () => {
    const measured: ProviderProbe = { status: "ok", signature: probeSignature(configured()), latencyMs: 120 };
    const probes = { "custom-api:1": measured };

    expect(probeFor(configured(), probes)).toBe(measured);
    expect(probeFor({ ...configured(), model: "model-b" }, probes)).toBeUndefined();
    expect(probeFor(configured(), {})).toBeUndefined();
  });
});
