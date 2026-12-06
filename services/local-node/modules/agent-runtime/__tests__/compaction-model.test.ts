import { beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ listRuns: vi.fn(), listRunSteps: vi.fn(), binding: vi.fn() }));
vi.mock("../session-store.js", () => ({
  agentRuntimeStore: { listRuns: mocks.listRuns, listRunSteps: mocks.listRunSteps },
}));
vi.mock("../backends/backend-binding.js", () => ({ resolveSessionBackend: mocks.binding }));
import { resolveCompactionModelRef } from "../backends/compaction-model.js";

const run = (id: string, model: string | null, kind?: string) => ({
  id, model, startedAt: "2026-11-09T00:00:00Z", metadata: kind ? { kind } : {},
});

beforeEach(() => {
  vi.clearAllMocks();
  mocks.listRunSteps.mockReturnValue([]);
  mocks.binding.mockReturnValue({ version: 1, id: "native", model: "provider/stale", workDir: null });
});

it("follows the newest ordinary run instead of the session binding", () => {
  mocks.listRuns.mockReturnValue([run("run-latest", "custom-api:1/gpt-6-astra"), run("run-old", "custom-api:1/deepseek-flash")]);
  expect(resolveCompactionModelRef("s")).toBe("custom-api:1/gpt-6-astra");
});

it("takes the caller's live selection over every stored record", () => {
  mocks.listRuns.mockReturnValue([run("run-latest", "custom-api:1/deepseek-flash")]);
  expect(resolveCompactionModelRef("s", " custom-api:1/gpt-6-astra ")).toBe("custom-api:1/gpt-6-astra");
});

it("prefers the last model-bearing step of that run", () => {
  mocks.listRuns.mockReturnValue([run("run-latest", "custom-api:1/deepseek-flash")]);
  mocks.listRunSteps.mockReturnValue([
    { id: "step-1", model: "custom-api:1/deepseek-flash" },
    { id: "step-2", model: "custom-api:1/gpt-6-astra" },
  ]);
  expect(resolveCompactionModelRef("s")).toBe("custom-api:1/gpt-6-astra");
});

it("skips a compaction run that still carries the stale binding model", () => {
  mocks.listRuns.mockReturnValue([
    run("run-create-compaction", "custom-api:1/deepseek-flash", "context-compaction"),
    run("run-latest", "custom-api:1/gpt-6-astra"),
  ]);
  expect(resolveCompactionModelRef("s")).toBe("custom-api:1/gpt-6-astra");
});

it("falls back to the stored binding when no ordinary run carries a model", () => {
  mocks.listRuns.mockReturnValue([]);
  expect(resolveCompactionModelRef("s")).toBe("provider/stale");
});

it("returns undefined when neither a run nor the binding names a model", () => {
  mocks.listRuns.mockReturnValue([]);
  mocks.binding.mockReturnValue({ version: 1, id: "native", model: null, workDir: null });
  expect(resolveCompactionModelRef("s")).toBeUndefined();
});
