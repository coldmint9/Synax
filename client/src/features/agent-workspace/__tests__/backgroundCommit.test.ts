import { beforeEach, describe, expect, it, vi } from "vitest";
import { useNotificationStore } from "../../../shared/state/notificationStore";

const commitSessionWorkspace = vi.fn();
const streamCommitMessage = vi.fn();
vi.mock("../../../adapters/transport/agentRuntime", () => ({
  agentRuntimeApi: {
    commitSessionWorkspace: (...args: unknown[]) => commitSessionWorkspace(...args),
    streamCommitMessage: (...args: unknown[]) => streamCommitMessage(...args),
  },
}));

const { startBackgroundCommit, isBackgroundCommitRunning, backgroundCommitKey } =
  await import("../backgroundCommit");

const base = {
  sessionId: "s1",
  rootId: "r1",
  branchLabel: "feature/x",
  generateBranch: "feature/x",
  push: false,
  includeUntracked: true,
  model: "p1/m1",
  locale: "zh" as const,
};

function run(overrides: Partial<Parameters<typeof startBackgroundCommit>[0]> = {}) {
  return new Promise<boolean>((resolve) => {
    const started = startBackgroundCommit({
      ...base,
      ...overrides,
      onSettled: () => resolve(started),
    });
    if (!started) resolve(started);
  });
}

const notes = () => useNotificationStore.getState().notifications;

beforeEach(() => {
  commitSessionWorkspace.mockReset();
  streamCommitMessage.mockReset();
  useNotificationStore.getState().clearAll();
  streamCommitMessage.mockImplementation(async (_id, _body, onEvent) => {
    onEvent({ type: "final", message: "feat: auto message\n\nbody" });
  });
});

describe("startBackgroundCommit", () => {
  it("generates, commits locally and notifies with the first line", async () => {
    commitSessionWorkspace.mockResolvedValue({
      branch: "feature/x", message: "feat: auto message\n\nbody", pushed: null, upstream: null,
    });
    await run();
    expect(streamCommitMessage.mock.calls[0][1]).toMatchObject({ model: "p1/m1", rootId: "r1", branch: "feature/x" });
    expect(commitSessionWorkspace).toHaveBeenCalledWith("s1", {
      rootId: "r1", message: "feat: auto message\n\nbody", push: false,
    });
    expect(notes()[0]).toMatchObject({ type: "success", detail: "feat: auto message" });
    expect(notes()[0].message).toContain("已在本地提交");
  });

  it("commits and pushes when asked and keeps the chosen options", async () => {
    commitSessionWorkspace.mockResolvedValue({
      branch: "feature/x", message: "feat: auto message", pushed: true, upstream: "origin/feature/x",
    });
    await run({ push: true, includeUntracked: false });
    expect(streamCommitMessage.mock.calls[0][1]).toMatchObject({ includeUntracked: false });
    expect(commitSessionWorkspace).toHaveBeenCalledWith("s1", {
      rootId: "r1", message: "feat: auto message\n\nbody", includeUntracked: false,
    });
    expect(notes()[0].message).toContain("已提交并推送");
  });

  it("does not commit when generation fails and says so", async () => {
    streamCommitMessage.mockRejectedValue(new Error("model down"));
    await run({ push: true });
    expect(commitSessionWorkspace).not.toHaveBeenCalled();
    expect(notes()[0]).toMatchObject({ type: "error", detail: "model down" });
    expect(notes()[0].message).toContain("生成失败");
  });

  it("reports a commit failure", async () => {
    commitSessionWorkspace.mockRejectedValue(Object.assign(new Error("hook rejected"), { code: "GIT_COMMIT_FAILED" }));
    await run();
    expect(notes()[0]).toMatchObject({ type: "error", detail: "hook rejected" });
    expect(notes()[0].message).toContain("提交失败");
  });

  it("reports a push failure separately from the local commit", async () => {
    commitSessionWorkspace.mockRejectedValue(Object.assign(new Error("remote rejected"), { code: "GIT_PUSH_FAILED" }));
    await run({ push: true });
    expect(notes()[0].message).toContain("推送失败");
    expect(notes()[0].detail).toBe("remote rejected");
  });

  it("refuses a second task for the same branch while one is running", async () => {
    let release!: () => void;
    commitSessionWorkspace.mockReturnValue(
      new Promise((resolve) => {
        release = () => resolve({ branch: "feature/x", message: "m", pushed: null, upstream: null });
      }),
    );
    const first = run();
    const key = backgroundCommitKey("s1", "r1", "feature/x");
    expect(isBackgroundCommitRunning(key)).toBe(true);
    expect(startBackgroundCommit({ ...base })).toBe(false);
    expect(startBackgroundCommit({ ...base, branchLabel: "feature/y" })).toBe(true);
    await vi.waitFor(() => expect(commitSessionWorkspace).toHaveBeenCalled());
    release();
    await first;
    expect(isBackgroundCommitRunning(key)).toBe(false);
    expect(commitSessionWorkspace.mock.calls.filter((c) => c[1].message === "feat: auto message\n\nbody").length).toBe(2);
  });
});
