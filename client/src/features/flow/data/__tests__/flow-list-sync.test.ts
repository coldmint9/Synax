import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, renderHook } from "@testing-library/react";

const sync = vi.hoisted(() => ({
  start: vi.fn(async () => {}),
  reload: vi.fn(async () => {}),
  stop: vi.fn(),
}));
const readDirectory = vi.hoisted(() => vi.fn(async () => true));
const recovery = vi.hoisted(() => ({
  directoryChanged: undefined as (() => void) | undefined,
  listener: undefined as (() => void) | undefined,
  unsubscribe: vi.fn(),
}));

vi.mock("../flow-sync", () => ({
  createFlowSync: (_deps: unknown, changed: () => void) => {
    recovery.directoryChanged = changed;
    return sync;
  },
}));
vi.mock("../flow-directory", () => ({
  refreshFlowDirectory: readDirectory,
}));
vi.mock("../flow-outbox", () => ({
  getFlowOutbox: () => ({}),
}));
vi.mock("../../../../shared/lib/apiConnectivity", () => ({
  onApiRecovery: (listener: () => void) => {
    recovery.listener = listener;
    return recovery.unsubscribe;
  },
}));

import {
  resetFlowListSyncForTests,
  retainFlowListSync,
  useFlowListSync,
} from "../flow-list-sync";

afterEach(() => {
  cleanup();
  resetFlowListSyncForTests();
  sync.start.mockClear();
  sync.reload.mockClear();
  sync.stop.mockClear();
  readDirectory.mockReset().mockResolvedValue(true);
  recovery.listener = undefined;
  recovery.unsubscribe.mockClear();
});

describe("retainFlowListSync", () => {
  it("starts one shared sync and stops only after the last retain is released", () => {
    const first = retainFlowListSync();
    const second = retainFlowListSync();
    expect(sync.start).toHaveBeenCalledTimes(1);
    first();
    expect(sync.stop).not.toHaveBeenCalled();
    second();
    expect(sync.stop).toHaveBeenCalledTimes(1);
  });
});

it("publishes the latest member data when a change overlaps a read from another surface", async () => {
  const { refreshFlowDirectory } = await vi.importActual<typeof import("../flow-directory")>("../flow-directory");
  const { flowApi } = await import("../../../../adapters/transport/flow");
  const { useFlowStore } = await import("../flow-store");
  const entry = {
    member: { agentId: "qa", name: "小验", role: "独立复核", hue: 0, joinedSeq: 0 },
    directChannelId: "direct-qa", channels: [],
  };
  let finish!: () => void;
  const directory = vi.spyOn(flowApi, "directory")
    .mockImplementationOnce(() => new Promise(resolve => { finish = () => resolve([]); }))
    .mockResolvedValue([entry]);
  try {
    const before = refreshFlowDirectory();
    const changes = [refreshFlowDirectory(true), refreshFlowDirectory(true)];
    finish();
    await Promise.all([before, ...changes]);
    expect(directory).toHaveBeenCalledTimes(2);
    expect(useFlowStore.getState().directory).toEqual([entry]);
  } finally {
    directory.mockRestore();
    useFlowStore.getState().reset();
  }
});

describe("useFlowListSync", () => {
  it("re-reads the list and directory when the API recovers", async () => {
    renderHook(() => useFlowListSync(true));
    await vi.waitFor(() => expect(readDirectory).toHaveBeenCalledTimes(1));
    expect(sync.start).toHaveBeenCalledTimes(1);

    recovery.listener?.();

    expect(sync.reload).toHaveBeenCalledTimes(1);
    await vi.waitFor(() => expect(readDirectory).toHaveBeenCalledTimes(2));
  });

  it("reads the directory again when hires or role edits arrive during the initial read", async () => {
    let finish!: (success: boolean) => void;
    readDirectory.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const stop = retainFlowListSync();
    recovery.directoryChanged?.();
    recovery.directoryChanged?.();
    expect(readDirectory).toHaveBeenCalledTimes(1);
    finish(true);
    await vi.waitFor(() => expect(readDirectory).toHaveBeenCalledTimes(2));
    stop();
    recovery.directoryChanged?.();
    expect(readDirectory).toHaveBeenCalledTimes(2);
  });

  it("retries a directory read that failed at startup", async () => {
    vi.useFakeTimers();
    try {
      readDirectory
        .mockResolvedValueOnce(false)
        .mockResolvedValueOnce(true);
      renderHook(() => useFlowListSync(true));
      await vi.advanceTimersByTimeAsync(0);
      expect(readDirectory).toHaveBeenCalledTimes(1);

      await vi.advanceTimersByTimeAsync(500);
      expect(readDirectory).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });
});
