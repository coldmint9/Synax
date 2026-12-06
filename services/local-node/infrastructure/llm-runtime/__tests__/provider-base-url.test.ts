import { describe, expect, it } from "vitest";
import { normalizeProviderBaseUrl } from "../provider-base-url.js";

describe("normalizeProviderBaseUrl", () => {
  it("appends the version segment when the base URL only names the host", () => {
    expect(
      normalizeProviderBaseUrl("https://gateway.example", "openai-responses"),
    ).toBe("https://gateway.example/v1");
    expect(normalizeProviderBaseUrl("https://gateway.example/", "openai")).toBe(
      "https://gateway.example/v1",
    );
    expect(
      normalizeProviderBaseUrl("http://127.0.0.1:3210", "anthropic"),
    ).toBe("http://127.0.0.1:3210/v1");
  });

  it("keeps a base URL that already carries a version segment", () => {
    expect(
      normalizeProviderBaseUrl("https://openrouter.ai/api/v1", "openai"),
    ).toBe("https://openrouter.ai/api/v1");
    expect(
      normalizeProviderBaseUrl("https://gateway.example/api/V1/", "openai-responses"),
    ).toBe("https://gateway.example/api/V1");
  });

  it("appends the version segment to a prefix that is not versioned", () => {
    expect(
      normalizeProviderBaseUrl("https://gateway.example/openai", "openai"),
    ).toBe("https://gateway.example/openai/v1");
  });

  it("keeps query parameters and does not touch jev endpoints", () => {
    expect(
      normalizeProviderBaseUrl("https://gateway.example?tenant=a", "openai"),
    ).toBe("https://gateway.example/v1?tenant=a");
    expect(
      normalizeProviderBaseUrl("https://typesafe.example/api/v1", "jev"),
    ).toBe("https://typesafe.example/api/v1");
  });

  it("leaves empty and unparseable values for the caller to reject", () => {
    expect(normalizeProviderBaseUrl(undefined, "openai")).toBeUndefined();
    expect(normalizeProviderBaseUrl("  ", "openai")).toBe("  ");
    expect(normalizeProviderBaseUrl("not a url", "openai")).toBe("not a url");
  });
});
