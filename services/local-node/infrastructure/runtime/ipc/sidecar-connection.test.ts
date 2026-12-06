import { afterEach, expect, it, vi } from "vitest";

vi.mock("./sidecar-client.js", () => ({
  RuntimeSidecarClient: class {
    readonly close = vi.fn();
  },
}));

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

it("keeps separate connection caches for repository, data and control traffic", async () => {
  vi.stubEnv("SYNAX_RUNTIME_SIDECAR_SOCKET", "/tmp/sidecar-a.sock");
  vi.stubEnv("SYNAX_RUNTIME_SIDECAR_TOKEN", "test-token");
  const { runtimeClient, runtimeDataClient, runtimeControlClient } = await import("./sidecar-connection.js");
  const repository = runtimeClient();
  const data = runtimeDataClient();
  const control = runtimeControlClient();

  expect(new Set([repository, data, control]).size).toBe(3);
  expect(runtimeClient()).toBe(repository);
  expect(runtimeDataClient()).toBe(data);
  expect(runtimeControlClient()).toBe(control);

  vi.stubEnv("SYNAX_RUNTIME_SIDECAR_TOKEN", "rotated-test-token");
  expect(runtimeClient()).not.toBe(repository);
  expect(repository.close).toHaveBeenCalledOnce();
  expect(data?.close).not.toHaveBeenCalled();
  expect(runtimeDataClient()).not.toBe(data);
  expect(runtimeControlClient()).not.toBe(control);
  expect(data?.close).toHaveBeenCalledOnce();
  expect(control?.close).toHaveBeenCalledOnce();
});

it("closes the cached connection when credentials are cleared", async () => {
  vi.stubEnv("SYNAX_RUNTIME_SIDECAR_SOCKET", "/tmp/sidecar-a.sock");
  vi.stubEnv("SYNAX_RUNTIME_SIDECAR_TOKEN", "test-token");
  const { runtimeClient } = await import("./sidecar-connection.js");
  const original = runtimeClient();

  vi.stubEnv("SYNAX_RUNTIME_SIDECAR_TOKEN", undefined);
  expect(runtimeClient).toThrow("Rust runtime connection is not ready.");
  expect(original.close).toHaveBeenCalledOnce();

  vi.stubEnv("SYNAX_RUNTIME_SIDECAR_TOKEN", "test-token");
  expect(runtimeClient()).not.toBe(original);
});
