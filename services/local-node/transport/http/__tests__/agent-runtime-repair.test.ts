import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const recovery = vi.hoisted(() => ({ ensureSessionRecovered: vi.fn(async () => {}) }));


vi.mock("../../../modules/agent-runtime/session-recovery.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../modules/agent-runtime/session-recovery.js")>();
  return { ...actual, ensureSessionRecovered: recovery.ensureSessionRecovered };
});

const plan = {
  mode: "truncate" as const,
  keepFrames: 12,
  dropFrames: 3,
  keepCommit: 2,
  missingPayloads: 1,
};

async function postRepair(sessionId: string, body: unknown): Promise<Response> {
  const { agentRuntimeRoutes } = await import("../agent-runtime/index.js");
  return agentRuntimeRoutes.request(`http://localhost/sessions/${sessionId}/repair`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

describe("POST /sessions/:sessionId/repair", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    recovery.ensureSessionRecovered.mockReset();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("plans a repair without loading the history that fails", async () => {
    const { RuntimeSidecarError } = await import("../../../modules/agent-runtime/sidecar/sidecar-client.js");
    recovery.ensureSessionRecovered.mockRejectedValueOnce(new RuntimeSidecarError({
      type: "error", message: "session unavailable (corrupt)", code: "session_unavailable", kind: "corrupt",
    }));
    const { runtimeFacade } = await import("../../../modules/agent-runtime/sidecar/runtime-facade.js");
    const repair = vi.spyOn(runtimeFacade, "sessionRepair").mockResolvedValueOnce(plan);
    const { agentRuntimeStore } = await import("../../../modules/agent-runtime/session-store.js");
    const hydrate = vi.spyOn(agentRuntimeStore, "hydrateSession");

    const response = await postRepair("sess-broken", { dryRun: true });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(plan);
    expect(repair).toHaveBeenCalledWith("sess-broken", true);
    
    expect(recovery.ensureSessionRecovered).not.toHaveBeenCalled();
    expect(hydrate).not.toHaveBeenCalled();
  }, 60_000);

  it("treats an omitted dryRun as a plan and forwards an explicit apply", async () => {
    const { runtimeFacade } = await import("../../../modules/agent-runtime/sidecar/runtime-facade.js");
    const repair = vi.spyOn(runtimeFacade, "sessionRepair").mockResolvedValue(plan);

    expect((await postRepair("sess-broken", undefined)).status).toBe(200);
    expect((await postRepair("sess-broken", { dryRun: "false" })).status).toBe(200);
    expect((await postRepair("sess-broken", { dryRun: false })).status).toBe(200);

    expect(repair.mock.calls).toEqual([
      ["sess-broken", true],
      ["sess-broken", true],
      ["sess-broken", false],
    ]);
  }, 60_000);
});
