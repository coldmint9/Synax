import { afterEach, describe, expect, it, vi } from "vitest";
import {
  agentRuntimeApi,
  type PermissionDecision,
} from "../../../../adapters/transport/agentRuntime";
import { AppError } from "../../../../shared/lib/appError";
import {
  markPermissionSettled,
  submitPermissionReply,
} from "../permissionReply";

const pending = {
  id: "p1",
  sessionId: "child",
  runId: "run-child",
  action: "ask",
  resolvedAt: null,
} as PermissionDecision;

afterEach(() => {
  vi.restoreAllMocks();
});

describe("permission replies", () => {
  it("returns a decision the host accepted", async () => {
    const resolved = { ...pending, action: "allow", userReply: "once", resolvedAt: "2026-11-11T00:00:00.000Z" };
    vi.spyOn(agentRuntimeApi, "replyPermission").mockResolvedValue(
      resolved as PermissionDecision,
    );

    await expect(
      submitPermissionReply("child", "p1", "once"),
    ).resolves.toEqual(resolved);
  });

  it.each([
    new AppError("Permission was already resolved differently.", {
      level: "business",
      code: "PERMISSION_CONFLICT",
      statusCode: 409,
    }),
    new AppError("This permission no longer belongs to the active execution.", {
      level: "business",
      code: "PERMISSION_EXPIRED",
      statusCode: 409,
    }),
    new AppError("Permission request is already resolved.", {
      level: "business",
      statusCode: 400,
    }),
  ])("treats an approval settled elsewhere as no reply: %s", async (error) => {
    vi.spyOn(agentRuntimeApi, "replyPermission").mockRejectedValue(error);

    await expect(
      submitPermissionReply("child", "p1", "once"),
    ).resolves.toBeNull();
  });

  it("keeps real failures as errors", async () => {
    const failure = new AppError("Network request failed", {
      level: "system",
      statusCode: 503,
    });
    vi.spyOn(agentRuntimeApi, "replyPermission").mockRejectedValue(failure);

    await expect(
      submitPermissionReply("child", "p1", "once"),
    ).rejects.toBe(failure);
  });

  it("stamps a settled card once so it leaves the pending queue", () => {
    const settled = markPermissionSettled(pending);
    expect(settled.resolvedAt).toEqual(expect.any(String));
    expect(markPermissionSettled(settled)).toBe(settled);
  });
});
