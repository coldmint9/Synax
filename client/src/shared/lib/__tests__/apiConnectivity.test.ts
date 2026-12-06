import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useNotificationStore } from "../../state/notificationStore";
import {
  API_CONNECTIVITY_NOTIFICATION_ID,
  notifyConnectivityFailure,
  probeApiHealth,
  startApiConnectivityMonitor,
  useApiConnectivityStore,
} from "../apiConnectivity";
import { handleError } from "../errors";
import { createOfflineError } from "../appError";

vi.mock("../services/local-node/runtimeEventBus", () => ({ resumeRuntimeEventBus: vi.fn() }));

const initialState = {
  browserOnline: true,
  apiReachable: "unknown" as const,
  failureCount: 0,
  lastCheckedAt: null,
  recoveryVersion: 0,
};

function desktopApi(value: unknown): void {
  (window as unknown as { electronAPI?: unknown }).electronAPI = value;
}

describe("notifyConnectivityFailure", () => {
  beforeEach(() => {
    useNotificationStore.setState({ notifications: [], unreadCount: 0 });
    useApiConnectivityStore.setState(initialState);
  });

  it("does not create a notification for connectivity failures", () => {
    notifyConnectivityFailure("网络连接失败，无法访问后端服务");
    notifyConnectivityFailure("网络连接失败，无法访问后端服务");
    notifyConnectivityFailure("网络连接失败，无法访问后端服务");

    const items = useNotificationStore.getState().notifications;
    expect(items).toHaveLength(0);
  });

  it("keeps the compatibility arguments without creating a notification", () => {
    notifyConnectivityFailure("网络连接失败，无法访问后端服务");
    notifyConnectivityFailure("网络连接失败，无法访问后端服务", false);

    const items = useNotificationStore.getState().notifications;
    expect(items).toHaveLength(0);
  });
});

describe("handleError connectivity", () => {
  beforeEach(() => {
    useNotificationStore.setState({ notifications: [], unreadCount: 0 });
    useApiConnectivityStore.setState(initialState);
  });

  it("keeps offline errors out of the notification stack", () => {
    handleError(createOfflineError());
    handleError(createOfflineError());

    const items = useNotificationStore.getState().notifications;
    expect(items).toHaveLength(0);
  });

  it("keeps fetch network failures out of the notification stack", () => {
    handleError(new TypeError("Failed to fetch"));
    handleError(new TypeError("Failed to fetch"));

    const items = useNotificationStore.getState().notifications;
    expect(items).toHaveLength(0);
    expect(useApiConnectivityStore.getState().apiReachable).toBe("degraded");
  });

  it("ignores intentional request cancellation", () => {
    handleError(new DOMException("Aborted", "AbortError"));

    expect(useApiConnectivityStore.getState().apiReachable).toBe("unknown");
    expect(useApiConnectivityStore.getState().failureCount).toBe(0);
    expect(useNotificationStore.getState().notifications).toHaveLength(0);
  });
});

describe("useApiConnectivityStore", () => {
  beforeEach(() => {
    useNotificationStore.setState({ notifications: [], unreadCount: 0 });
    useApiConnectivityStore.setState(initialState);
  });

  it("dismisses connectivity toast after recovery", () => {
    useApiConnectivityStore.setState({ apiReachable: "unreachable" });
    useNotificationStore.getState().pushAggregated({
      id: API_CONNECTIVITY_NOTIFICATION_ID,
      type: "warning",
      message: "offline",
      duration: 0,
    });
    useApiConnectivityStore.getState().markSuccess();

    const toast = useNotificationStore
      .getState()
      .notifications.find((n) => n.id === API_CONNECTIVITY_NOTIFICATION_ID);
    expect(toast?.visible).toBe(false);
  });

  it("never raises a disconnect mark during the startup grace window", () => {
    for (let attempt = 0; attempt < 5; attempt += 1)
      useApiConnectivityStore.getState().markFailure(true);

    expect(useApiConnectivityStore.getState().apiReachable).toBe("degraded");
    expect(useApiConnectivityStore.getState().failureCount).toBe(5);
  });

  it("latches unreachable only after repeated confirmed failures past the grace window", () => {
    vi.useFakeTimers();
    vi.setSystemTime(Date.now() + 60_000);
    try {
      useApiConnectivityStore.getState().markFailure(true);
      expect(useApiConnectivityStore.getState().apiReachable).toBe("degraded");
      useApiConnectivityStore.getState().markFailure(true);
      expect(useApiConnectivityStore.getState().apiReachable).toBe("degraded");
      useApiConnectivityStore.getState().markFailure(true);
      expect(useApiConnectivityStore.getState().apiReachable).toBe("unreachable");
    } finally {
      vi.useRealTimers();
    }
  });

  it("recovers from an unconfirmed failure on the next answer", () => {
    useApiConnectivityStore.getState().markFailure();
    expect(useApiConnectivityStore.getState().apiReachable).toBe("degraded");
    useApiConnectivityStore.getState().markSuccess();
    expect(useApiConnectivityStore.getState().apiReachable).toBe("reachable");
    expect(useApiConnectivityStore.getState().recoveryVersion).toBe(1);
  });
});

describe("health probe", () => {
  afterEach(() => {
    delete (window as unknown as { electronAPI?: unknown }).electronAPI;
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    useApiConnectivityStore.setState(initialState);
  });

  it("probes through the desktop runtime so a busy page cannot queue it", async () => {
    const checkApiHealth = vi.fn().mockResolvedValue(true);
    desktopApi({ checkApiHealth });
    const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    useApiConnectivityStore.setState({ apiReachable: "unreachable" });

    await expect(probeApiHealth()).resolves.toBe(true);
    expect(checkApiHealth).toHaveBeenCalledTimes(1);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(useApiConnectivityStore.getState().apiReachable).toBe("reachable");
  });

  it("treats a failed desktop probe as a transport failure", async () => {
    const checkApiHealth = vi.fn().mockRejectedValue(new Error("runtime gone"));
    desktopApi({ checkApiHealth });
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(null, { status: 200 })));

    await expect(probeApiHealth()).resolves.toBe(false);
    expect(useApiConnectivityStore.getState().apiReachable).toBe("degraded");
  });

  it("falls back to the loopback fetch outside the desktop shell", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);

    await expect(probeApiHealth()).resolves.toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(useApiConnectivityStore.getState().apiReachable).toBe("reachable");
  });
});

describe("connectivity monitor wake recovery", () => {
  let stop: (() => void) | undefined;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(navigator, "onLine", "get").mockReturnValue(true);
    useApiConnectivityStore.setState({
      browserOnline: true,
      apiReachable: "reachable",
      recoveryVersion: 0,
    });
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(new Response(null, { status: 200 })),
    );
  });

  afterEach(async () => {
    stop?.();
    await vi.advanceTimersByTimeAsync(0);
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("checks a burst of focus events without broadcasting a false recovery", async () => {
    stop = startApiConnectivityMonitor();
    await vi.advanceTimersByTimeAsync(0);
    vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
    document.dispatchEvent(new Event("visibilitychange"));
    window.dispatchEvent(new Event("focus"));
    window.dispatchEvent(new Event("online"));
    await vi.advanceTimersByTimeAsync(0);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(useApiConnectivityStore.getState().recoveryVersion).toBe(0);
  });

  it("checks real timer suspension without reconnecting a healthy runtime", async () => {
    vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
    stop = startApiConnectivityMonitor();
    await vi.advanceTimersByTimeAsync(0);
    vi.setSystemTime(Date.now() + 60_000);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(useApiConnectivityStore.getState().recoveryVersion).toBe(0);
  });

  it("retries a rejected probe within seconds instead of waiting for the next heartbeat", async () => {
    stop = startApiConnectivityMonitor();
    await vi.advanceTimersByTimeAsync(0);
    vi.mocked(fetch).mockRejectedValueOnce(new TypeError("Failed to fetch"));
    window.dispatchEvent(new Event("focus"));
    await vi.advanceTimersByTimeAsync(0);
    
    expect(useApiConnectivityStore.getState().apiReachable).toBe("degraded");
    expect(useApiConnectivityStore.getState().recoveryVersion).toBe(0);
    
    await vi.advanceTimersByTimeAsync(2_000);
    expect(useApiConnectivityStore.getState().apiReachable).toBe("reachable");
    expect(useApiConnectivityStore.getState().recoveryVersion).toBe(1);
    expect(fetch).toHaveBeenCalledTimes(3);
  });

  it("resynchronizes a stale browser offline flag on focus", async () => {
    stop = startApiConnectivityMonitor();
    await vi.advanceTimersByTimeAsync(0);
    useApiConnectivityStore.getState().setBrowserOnline(false);
    window.dispatchEvent(new Event("focus"));
    await vi.advanceTimersByTimeAsync(0);
    expect(useApiConnectivityStore.getState().browserOnline).toBe(true);
  });

  it("coalesces health probes and retains a wake request while a probe is pending", async () => {
    let resolve!: (response: Response) => void;
    vi.mocked(fetch).mockImplementation(
      () =>
        new Promise<Response>((r) => {
          resolve = r;
        }),
    );
    useApiConnectivityStore.setState({ apiReachable: "unreachable" });
    const first = probeApiHealth();
    const resumed = probeApiHealth(true);
    expect(resumed).toBe(first);
    resolve(new Response(null, { status: 200 }));
    await resumed;
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(useApiConnectivityStore.getState().recoveryVersion).toBe(1);
  });

  it("does not treat hidden-tab timer throttling as a wake event", async () => {
    vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    stop = startApiConnectivityMonitor();
    await vi.advanceTimersByTimeAsync(0);
    vi.setSystemTime(Date.now() + 60_000);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(useApiConnectivityStore.getState().recoveryVersion).toBe(0);
  });

  it("does not block a reachable local server when the network adapter reports offline", async () => {
    stop = startApiConnectivityMonitor();
    await vi.advanceTimersByTimeAsync(0);
    useApiConnectivityStore.getState().setBrowserOnline(false);
    expect(useApiConnectivityStore.getState().apiReachable).toBe("degraded");
    
    await vi.advanceTimersByTimeAsync(2_000);
    expect(useApiConnectivityStore.getState().apiReachable).toBe("reachable");
  });

  it("removes lifecycle listeners and timers on stop", async () => {
    stop = startApiConnectivityMonitor();
    await vi.advanceTimersByTimeAsync(0);
    stop();
    window.dispatchEvent(new Event("focus"));
    window.dispatchEvent(new Event("pageshow"));
    window.dispatchEvent(new Event("online"));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});
