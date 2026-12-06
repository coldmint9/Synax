import { expect, it } from "vitest";
import { providerIdentityChanged } from "../backends/provider-identity.js";

const identity = {
  providerId: "custom-api",
  model: "gpt-6-astra",
  apiFormat: "openai",
  baseUrl: "https://a.example/v1",
};

it("never swaps a loop that recorded no provider of its own", () => {
  expect(providerIdentityChanged(undefined, identity)).toBe(false);
});

it("treats a changed model, protocol or endpoint as another provider", () => {
  expect(providerIdentityChanged(identity, { ...identity, model: "gpt-6-sol" })).toBe(true);
  expect(providerIdentityChanged(identity, { ...identity, apiFormat: "anthropic" })).toBe(true);
  expect(providerIdentityChanged(identity, { ...identity, baseUrl: "https://b.example/v1" })).toBe(true);
});

it("keeps the identity when only transport state differs", () => {
  expect(providerIdentityChanged(identity, { ...identity, providerId: "another" })).toBe(false);
});
