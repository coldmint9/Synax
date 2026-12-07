import { EventEmitter } from "node:events";
import { beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ supported: true, notices: [] as any[], setBadge: vi.fn() }));
vi.mock("electron", () => ({
  app: { dock: { setBadge: mocks.setBadge } },
  Notification: class extends EventEmitter {
    static isSupported() {
      return mocks.supported;
    }
    show = vi.fn();
    close = vi.fn();
    constructor(public options: any) {
      super();
      mocks.notices.push(this);
    }
  },
}));
import {
  SessionNotifications,
  isTrustedNotificationSender,
} from "./session-notifications";
const payload = {
  id: "event-1",
  projectId: "p1",
  sessionId: "s1",
  kind: "completed",
  title: "Build a feature",
  body: "Session completed",
};
const win = () => ({
  isDestroyed: () => false,
  isFocused: () => false,
  isVisible: () => true,
  isMinimized: () => true,
  restore: vi.fn(),
  show: vi.fn(),
  focus: vi.fn(),
  webContents: { send: vi.fn(), mainFrame: {}, isDestroyed: () => false },
});
beforeEach(() => {
  mocks.notices.length = 0;
  mocks.supported = true;
  mocks.setBadge.mockClear();
});
describe("native session notifications", () => {
  it("counts unread sessions on macOS until focus, dismissal or disable", () => {
    const platform = vi.spyOn(process, "platform", "get").mockReturnValue("darwin");
    try {
      const window = win();
      const service = new SessionNotifications(() => window as any, async () => window as any, "/icon.png");
      service.setEnabled(true);
      service.show(payload);
      expect(mocks.setBadge).toHaveBeenLastCalledWith("1");
      expect(service.show(payload)).toBe(false);
      
      mocks.notices[0].emit("close");
      expect(mocks.setBadge).toHaveBeenLastCalledWith("1");
      service.show({ ...payload, id: "event-2" });
      expect(mocks.setBadge).toHaveBeenLastCalledWith("1");
      service.show({ ...payload, id: "event-3", sessionId: "s2" });
      expect(mocks.setBadge).toHaveBeenLastCalledWith("2");
      service.dismiss("s1");
      expect(mocks.setBadge).toHaveBeenLastCalledWith("1");
      service.clearBadge();
      expect(mocks.setBadge).toHaveBeenLastCalledWith("");
      service.show({ ...payload, id: "event-4" });
      service.setEnabled(false);
      expect(mocks.setBadge).toHaveBeenLastCalledWith("");
    } finally {
      platform.mockRestore();
    }
  });
  it("removes failed deliveries from the macOS badge and clears it on activation", async () => {
    const platform = vi.spyOn(process, "platform", "get").mockReturnValue("darwin");
    try {
      const window = win();
      const service = new SessionNotifications(() => window as any, async () => window as any, "/icon.png");
      service.setEnabled(true);
      service.show(payload);
      mocks.notices[0].emit("failed");
      expect(mocks.setBadge).toHaveBeenLastCalledWith("");
      service.show(payload);
      expect(mocks.setBadge).toHaveBeenLastCalledWith("1");
      mocks.notices[1].emit("click");
      await Promise.resolve();
      expect(mocks.setBadge).toHaveBeenLastCalledWith("");
    } finally {
      platform.mockRestore();
    }
  });
  it("does not use the Dock API on other platforms", () => {
    const platform = vi.spyOn(process, "platform", "get").mockReturnValue("win32");
    try {
      const window = win();
      const service = new SessionNotifications(() => window as any, async () => window as any, "/icon.png");
      service.setEnabled(true);
      service.show(payload);
      service.clearBadge();
      service.dispose();
      expect(mocks.setBadge).not.toHaveBeenCalled();
    } finally {
      platform.mockRestore();
    }
  });
  it("respects the preference and native support, and stays silent while the window is in front", () => {
    const platform = vi.spyOn(process, "platform", "get").mockReturnValue("darwin");
    try {
      const window = win();
      const service = new SessionNotifications(
        () => window as any,
        async () => window as any,
        "/synax-icon.png",
      );
      expect(service.show(payload)).toBe(false);
      service.setEnabled(true);
      mocks.supported = false;
      expect(service.show(payload)).toBe(false);
      mocks.supported = true;
      window.isFocused = () => true;
      window.isMinimized = () => false;
      
      
      expect(service.show(payload)).toBe(false);
      expect(mocks.notices).toHaveLength(0);
      expect(mocks.setBadge).not.toHaveBeenCalled();
      window.isFocused = () => false;
      expect(service.show(payload)).toBe(true);
      expect(mocks.notices).toHaveLength(1);
      expect(mocks.notices[0].options).toMatchObject({ silent: false });
      expect(mocks.setBadge).toHaveBeenLastCalledWith("1");
    } finally {
      platform.mockRestore();
    }
  });
  it("keeps notifying a minimized or closed window, where the user cannot see the session", () => {
    const minimized = win();
    minimized.isFocused = () => false;
    const service = new SessionNotifications(
      () => minimized as any,
      async () => minimized as any,
      "/synax-icon.png",
    );
    service.setEnabled(true);
    expect(service.show(payload)).toBe(true);
    expect(mocks.notices).toHaveLength(1);
    const closed = new SessionNotifications(
      () => null,
      async () => null,
      "/synax-icon.png",
    );
    closed.setEnabled(true);
    expect(closed.show({ ...payload, id: "event-2" })).toBe(true);
    expect(mocks.notices).toHaveLength(2);
  });
  it("still opens the session when the OS closes the banner as it is activated", async () => {
    const window = win();
    const service = new SessionNotifications(
      () => window as any,
      async () => window as any,
      "/synax-icon.png",
    );
    service.setEnabled(true);
    service.setRendererReady(true);
    expect(service.show(payload)).toBe(true);
    
    
    
    mocks.notices[0].emit("close");
    mocks.notices[0].emit("click");
    await Promise.resolve();
    await Promise.resolve();
    expect(window.focus).toHaveBeenCalledOnce();
    expect(window.webContents.send).toHaveBeenCalledWith(
      "notifications:open-session",
      { projectId: "p1", sessionId: "s1", kind: "completed" },
    );
  });
  it("opens the session once when the same activation reports click and action", async () => {
    const window = win();
    const service = new SessionNotifications(
      () => window as any,
      async () => window as any,
      "/synax-icon.png",
    );
    service.setEnabled(true);
    service.setRendererReady(true);
    expect(service.show(payload)).toBe(true);
    mocks.notices[0].emit("click");
    mocks.notices[0].emit("action", {}, 0);
    await Promise.resolve();
    await Promise.resolve();
    expect(window.webContents.send).toHaveBeenCalledOnce();
  });
  it("deduplicates events, restores/focuses the window, and queues navigation until the renderer is ready", async () => {
    const window = win();
    const service = new SessionNotifications(
      () => window as any,
      async () => window as any,
      "/synax-icon.png",
    );
    service.setEnabled(true);
    expect(service.show(payload)).toBe(true);
    expect(mocks.notices[0].options).toMatchObject(
      process.platform === "darwin"
        ? { actions: [{ type: "button", text: "回复" }] }
        : { icon: "/synax-icon.png" },
    );
    expect(mocks.notices[0].options).not.toHaveProperty(
      process.platform === "darwin" ? "icon" : "actions",
    );
    expect(service.show(payload)).toBe(false);
    mocks.notices[0].emit("click");
    await Promise.resolve();
    await Promise.resolve();
    expect(window.restore).toHaveBeenCalledOnce();
    expect(window.focus).toHaveBeenCalledOnce();
    expect(window.webContents.send).not.toHaveBeenCalled();
    service.setRendererReady(true);
    expect(window.webContents.send).toHaveBeenCalledWith(
      "notifications:open-session",
      { projectId: "p1", sessionId: "s1", kind: "completed" },
    );
  });
  it("opens the session from the macOS reply button without a duplicate icon", async () => {
    const platform = vi.spyOn(process, "platform", "get").mockReturnValue("darwin");
    try {
      const window = win();
      const service = new SessionNotifications(
        () => window as any,
        async () => window as any,
        "/synax-icon.png",
      );
      service.setEnabled(true);
      service.setRendererReady(true);
      expect(service.show(payload)).toBe(true);
      expect(mocks.notices[0].options).toMatchObject({
        actions: [{ type: "button", text: "回复" }],
        sound: "default",
        silent: false,
      });
      expect(mocks.notices[0].options).not.toHaveProperty("icon");
      mocks.notices[0].emit("action", {}, 0);
      await Promise.resolve();
      expect(window.focus).toHaveBeenCalledOnce();
      expect(window.webContents.send).toHaveBeenCalledWith(
        "notifications:open-session",
        { projectId: "p1", sessionId: "s1", kind: "completed" },
      );
    } finally {
      platform.mockRestore();
    }
  });
  it("closes stale notifications on resume or opt-out and never accepts arbitrary paths", () => {
    const window = win();
    const service = new SessionNotifications(
      () => window as any,
      async () => window as any,
      "/synax-icon.png",
    );
    service.setEnabled(true);
    service.show(payload);
    service.dismiss("s1");
    expect(mocks.notices[0].close).toHaveBeenCalledOnce();
    expect(
      service.show({ ...payload, id: "bad", projectId: "../../outside" }),
    ).toBe(false);
    service.show({ ...payload, id: "event-2" });
    service.setEnabled(false);
    expect(mocks.notices[1].close).toHaveBeenCalledOnce();
  });
  it("replaces the same session's older notice and handles native delivery failures", () => {
    const window = win();
    const service = new SessionNotifications(
      () => window as any,
      async () => window as any,
      "/synax-icon.png",
    );
    service.setEnabled(true);
    service.show(payload);
    service.show({ ...payload, id: "event-2", kind: "input" });
    expect(mocks.notices[0].close).toHaveBeenCalledOnce();
    expect(() =>
      mocks.notices[1].emit("failed", {}, "OS rejected notification"),
    ).not.toThrow();
  });
  it("reopens a closed macOS-style window before delivering a retained notification click", async () => {
    const first = win(),
      reopened = win();
    let current: ReturnType<typeof win> | null = first;
    const ensure = vi.fn(async () => {
      current = reopened;
      return reopened as any;
    });
    const service = new SessionNotifications(
      () => current as any,
      ensure,
      "/synax-icon.png",
    );
    service.setEnabled(true);
    service.show(payload);
    current = null;
    mocks.notices[0].emit("click");
    await Promise.resolve();
    await Promise.resolve();
    expect(ensure).toHaveBeenCalledOnce();
    expect(reopened.focus).toHaveBeenCalledOnce();
    service.setRendererReady(true);
    expect(reopened.webContents.send).toHaveBeenCalledWith(
      "notifications:open-session",
      expect.objectContaining({ sessionId: "s1" }),
    );
  });

  it("does not open a notification dismissed because the session resumed or the preference changed", () => {
    const window = win();
    const service = new SessionNotifications(
      () => window as any,
      async () => window as any,
      "/synax-icon.png",
    );
    service.setEnabled(true);
    service.setRendererReady(true);
    service.show(payload);
    service.dismiss("s1");
    mocks.notices[0].emit("click");
    expect(window.focus).not.toHaveBeenCalled();
    service.show({ ...payload, id: "next" });
    service.setEnabled(false);
    mocks.notices[1].emit("click");
    expect(window.webContents.send).not.toHaveBeenCalled();
  });

  it.each(["completed", "failed", "input", "approval", "interrupted", "cancelled"] as const)(
    "accepts a %s notice for every suspended or settled state",
    (kind) => {
      const window = win();
      const service = new SessionNotifications(
        () => window as any,
        async () => window as any,
        "/synax-icon.png",
      );
      service.setEnabled(true);
      expect(service.show({ ...payload, id: `event-${kind}`, kind })).toBe(true);
      expect(mocks.notices).toHaveLength(1);
    },
  );
  it("rejects retired paused notifications", () => {
    const window = win();
    const service = new SessionNotifications(() => window as any, async () => window as any, "/icon.png");
    service.setEnabled(true);
    expect(service.show({ ...payload, kind: "paused" })).toBe(false);
    expect(mocks.notices).toHaveLength(0);
  });
  it("delivers with no window at all and recreates it when the notice is clicked", async () => {
    const reopened = win();
    const ensure = vi.fn(async () => reopened as any);
    const service = new SessionNotifications(
      () => null,
      ensure,
      "/synax-icon.png",
    );
    service.setEnabled(true);
    expect(service.show(payload)).toBe(true);
    expect(mocks.notices).toHaveLength(1);
    mocks.notices[0].emit("click");
    await Promise.resolve();
    await Promise.resolve();
    expect(ensure).toHaveBeenCalledOnce();
    expect(reopened.focus).toHaveBeenCalledOnce();
  });
  it("accepts only the main window's top-level app or exact development origin", () => {
    const window = win();
    const event = {
      sender: window.webContents,
      senderFrame: window.webContents.mainFrame,
    };
    Object.assign(event.senderFrame, { url: "app://./index.html" });
    expect(
      isTrustedNotificationSender(event as any, window as any, false, "5173"),
    ).toBe(true);
    Object.assign(event.senderFrame, {
      url: "http://localhost:5173/projects/p1/sessions",
    });
    expect(
      isTrustedNotificationSender(event as any, window as any, true, "5173"),
    ).toBe(true);
    expect(
      isTrustedNotificationSender(event as any, window as any, false, "5173"),
    ).toBe(false);
    expect(
      isTrustedNotificationSender(
        { ...event, senderFrame: { url: "http://localhost:5173/" } } as any,
        window as any,
        true,
        "5173",
      ),
    ).toBe(false);
    Object.assign(event.senderFrame, {
      url: "http://localhost:5173.evil.test/",
    });
    expect(
      isTrustedNotificationSender(event as any, window as any, true, "5173"),
    ).toBe(false);
  });
});
