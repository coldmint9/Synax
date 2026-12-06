import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { agentRuntimeRoutes } from "../agent-runtime/index.js";
import { runtimeFacade } from "../../../modules/agent-runtime/sidecar/runtime-facade.js";
import { agentRuntimeStore } from "../../../modules/agent-runtime/session-store.js";
import { RuntimeSidecarError } from "../../../modules/agent-runtime/sidecar/sidecar-client.js";
import { resetAgentRuntimeFixtures } from '../../../modules/agent-runtime/__tests__/agent-runtime-fixtures.js';

beforeEach(async () => {
  await resetAgentRuntimeFixtures();
});

afterEach(() => vi.restoreAllMocks());

it.each([
  "/sessions?projectId=p1&limit=20",
  "/sessions/badges?projectIds=p1",
  "/sessions/search?projectId=p1&q=hello",
  "/sessions/archive-candidates?projectId=p1",
  "/session-archives?projectId=p1",
])("reads %s without first loading the execution working set", async (url) => {
  const hydrate = vi.spyOn(agentRuntimeStore, "hydrateSessions")
    .mockRejectedValue(new Error("execution index must stay lazy"));
  const history = vi.spyOn(agentRuntimeStore, "hydrateSession")
    .mockRejectedValue(new Error("session history must stay lazy"));
  const list = vi.spyOn(runtimeFacade, url.startsWith("/sessions/badges") ? "listSessionBadges" : "listSessionProjection").mockResolvedValue([]);
  const response = await agentRuntimeRoutes.request(`http://localhost${url}`);
  expect(response.status).toBe(200);
  expect(list).toHaveBeenCalledTimes(1);
  expect(hydrate).not.toHaveBeenCalled();
  expect(history).not.toHaveBeenCalled();
});

const projectionMissing = async (): Promise<never> => {
  throw new RuntimeSidecarError({
    type: "error",
    code: "PROJECTION_MISSING",
    message: "session UI projection requires initialization",
  });
};






const collectionEndpoints = [
  { url: "/sessions/search?projectId=p1&q=hello", method: "GET" },
  { url: "/sessions/badges?projectIds=p1", method: "GET" },
  { url: "/sessions/archive-candidates?projectId=p1", method: "GET" },
  {
    url: "/sessions/archive-inactive",
    method: "POST",
    body: { projectId: "p1" },
  },
  {
    url: "/sessions/clear-inactive",
    method: "POST",
    body: { projectId: "p1" },
  },
] as const;

for (const endpoint of collectionEndpoints) {
  it(`never resolves ${endpoint.url} as a session resource`, async () => {
    const guard = vi
      .spyOn(runtimeFacade, "uiSnapshotAuthoritative")
      .mockImplementation(projectionMissing);
    vi.spyOn(runtimeFacade, "listSessionProjection").mockResolvedValue([]);
    const response = await agentRuntimeRoutes.request(
      `http://localhost${endpoint.url}`,
      "body" in endpoint
        ? {
            method: endpoint.method,
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(endpoint.body),
          }
        : undefined,
    );
    expect(response.status).not.toBe(404);
    expect(guard).not.toHaveBeenCalled();
  });
}







it("never reads the auto-resume snapshot as a session", async () => {
  const summary = vi.spyOn(agentRuntimeStore, "hydrateSessionSummary").mockResolvedValue();
  const guard = vi
    .spyOn(runtimeFacade, "uiSnapshotAuthoritative")
    .mockImplementation(projectionMissing);
  const response = await agentRuntimeRoutes.request(
    "http://localhost/sessions/auto-resume",
  );
  expect(response.status).toBe(200);
  expect(summary).not.toHaveBeenCalled();
  expect(guard).not.toHaveBeenCalled();
});

it("reports a deleted session without a durable registration as not found", async () => {
  vi.spyOn(runtimeFacade, "uiSnapshotAuthoritative").mockImplementation(
    projectionMissing,
  );
  vi.spyOn(runtimeFacade, "sessionExistence").mockResolvedValue("deleted");
  const response = await agentRuntimeRoutes.request(
    "http://localhost/sessions/ars_missing/snapshot",
  );
  expect(response.status).toBe(404);
  expect(await response.json()).toMatchObject({
    code: "NOT_FOUND",
    error: "Agent runtime resource not found: ars_missing",
  });
});

it("reports a lost projection of an existing session as retryable, not missing", async () => {
  vi.spyOn(runtimeFacade, "uiSnapshotAuthoritative").mockImplementation(
    projectionMissing,
  );
  vi.spyOn(runtimeFacade, "sessionExistence").mockResolvedValue("present");
  const response = await agentRuntimeRoutes.request(
    "http://localhost/sessions/ars_live/snapshot",
  );
  expect(response.status).toBe(503);
  expect(await response.json()).toMatchObject({ code: "PROJECTION_RECOVERING" });
});







it("keeps a just-created session retryable while its durable row lands", async () => {
  vi.spyOn(runtimeFacade, "uiSnapshotAuthoritative").mockImplementation(
    projectionMissing,
  );
  const existence = vi
    .spyOn(runtimeFacade, "sessionExistence")
    .mockResolvedValue("pending");
  const response = await agentRuntimeRoutes.request(
    "http://localhost/sessions/ars_spawning/summary",
  );
  expect(existence).toHaveBeenCalledWith("ars_spawning");
  expect(response.status).toBe(503);
  expect(await response.json()).toMatchObject({ code: "PROJECTION_RECOVERING" });
});

it("keeps guarding session detail reads", async () => {
  vi.spyOn(agentRuntimeStore, "hydrateSessionSummary").mockResolvedValue();
  const archived = {
    id: "ars_archived",
    status: "completed",
    sessionMetadata: { archivedAt: "2026-01-01" },
  };
  const guard = vi
    .spyOn(runtimeFacade, "uiSnapshotAuthoritative")
    .mockResolvedValue({ session: archived, run: null } as never);
  const response = await agentRuntimeRoutes.request(
    "http://localhost/sessions/ars_archived",
  );
  expect(guard).toHaveBeenCalledWith("ars_archived");
  expect(response.status).toBe(404);
});
