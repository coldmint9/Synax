import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  historyCommand: vi.fn(),
  append: vi.fn(),
}));

vi.mock("../../../infrastructure/runtime/ipc/sidecar-client.js", () => {
  class RuntimeSidecarError extends Error {
    readonly code: string;
    constructor(body: { type: "error"; code: string; message: string }) {
      super(body.message);
      this.name = "RuntimeSidecarError";
      this.code = body.code;
    }
  }
  class RuntimeSidecarClient {
    readonly historyCommand = mocks.historyCommand;
    close(): void {}
  }
  return { RuntimeSidecarClient, RuntimeSidecarError };
});
vi.mock("./history-upload.js", () => ({ appendHistoryPayload: mocks.append }));

import { RuntimeSidecarError } from "../../../infrastructure/runtime/ipc/sidecar-client.js";
import { persistWorkChange } from "./runtime-repository.js";

const work = { id: "w1", sessionId: "s", status: "active", progressVersion: 4 };

function spentBudget(): Error {
  return new RuntimeSidecarError({
    type: "error",
    code: "WORK_ANCHOR_REQUIRED",
    message: "work_delta requires a fresh work anchor",
  });
}

beforeEach(() => {
  process.env.SYNAX_RUNTIME_SIDECAR_SOCKET = "/tmp/work-anchor-fallback.sock";
  process.env.SYNAX_RUNTIME_SIDECAR_TOKEN = "test-token";
  mocks.historyCommand.mockReset();
  mocks.historyCommand.mockResolvedValue(new TextEncoder().encode("{}"));
  mocks.append.mockReset();
  mocks.append.mockResolvedValue({});
});

describe("work delta anchor fallback", () => {
  it("sends a patch while the anchor still has budget", async () => {
    await persistWorkChange("s", "work", work, { progressVersion: 5 });
    expect(mocks.historyCommand).toHaveBeenCalledTimes(1);
    expect(mocks.historyCommand.mock.calls[0]?.[0]).toMatchObject({
      sessionId: "s",
      operation: "work_delta",
      payload: { workId: "w1", patch: { progressVersion: 5 } },
    });
    expect(mocks.append).not.toHaveBeenCalled();
  });

  it("re-anchors the whole record when the sidecar reports a spent budget", async () => {
    mocks.historyCommand.mockRejectedValueOnce(spentBudget());
    await expect(
      persistWorkChange("s", "work", work, { progressVersion: 5 }),
    ).resolves.toBeUndefined();
    expect(mocks.historyCommand).toHaveBeenCalledTimes(1);
    expect(mocks.append).toHaveBeenCalledTimes(1);
    const [, sessionId, , payload] = mocks.append.mock.calls[0] as [
      unknown,
      string,
      string,
      { objects: unknown[] },
    ];
    expect(sessionId).toBe("s");
    expect(payload.objects).toEqual([
      { kind: "runtime.work", value: { ...work, sessionId: "s" } },
    ]);
  });

  it("keeps any other storage failure fatal", async () => {
    mocks.historyCommand.mockRejectedValueOnce(
      new RuntimeSidecarError({
        type: "error",
        code: "INVALID_COMMAND",
        message: "work_delta target is not a work record",
      }),
    );
    await expect(
      persistWorkChange("s", "work", work, { progressVersion: 5 }),
    ).rejects.toThrow("work_delta target is not a work record");
    expect(mocks.append).not.toHaveBeenCalled();
  });
});
