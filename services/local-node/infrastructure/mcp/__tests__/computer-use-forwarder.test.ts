import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = {
  available: true,
  postResult: true,
  posted: [] as Array<Record<string, unknown>>,
  handler: null as ((message: unknown) => void) | null,
};

vi.mock("../../runtime/parent-channel.js", () => ({
  parentChannelAvailable: () => mocks.available,
  postParentMessage: (message: unknown) => {
    mocks.posted.push(message as Record<string, unknown>);
    return mocks.postResult;
  },
  onParentMessage: (handler: (message: unknown) => void) => {
    mocks.handler = handler;
  },
}));

const { computerUseForwardingEnabled, forwardComputerUseCall, forwardComputerUseListTools, resetComputerUseForwarding } =
  await import("../computer-use-forwarder.js");

function respond(payload: Record<string, unknown>): void {
  mocks.handler?.(payload);
}

beforeEach(() => {
  mocks.available = true;
  mocks.postResult = true;
  mocks.posted = [];
  mocks.handler = null;
  process.env.SYNAX_COMPUTER_USE_FORWARD = "1";
  resetComputerUseForwarding();
});

afterEach(() => {
  delete process.env.SYNAX_COMPUTER_USE_FORWARD;
  resetComputerUseForwarding();
  vi.useRealTimers();
});

describe("Computer Use forwarding availability", () => {
  it("is off unless the host opted in", () => {
    delete process.env.SYNAX_COMPUTER_USE_FORWARD;
    expect(computerUseForwardingEnabled()).toBe(false);
  });

  it("is off without a parent channel even when opted in", () => {
    mocks.available = false;
    expect(computerUseForwardingEnabled()).toBe(false);
  });

  it("is on when the host opted in and a parent channel exists", () => {
    expect(computerUseForwardingEnabled()).toBe(true);
  });
});

describe("forwarded tool listing", () => {
  it("asks the host and returns the tool list", async () => {
    const pendingCall = forwardComputerUseListTools("session-a", 5_000);
    const sent = mocks.posted[0]!;
    expect(sent).toMatchObject({
      type: "mcp:computer-use-request",
      operation: "list-tools",
      sessionId: "session-a",
    });
    respond({
      type: "mcp:computer-use-response",
      requestId: sent.requestId,
      ok: true,
      tools: [{ name: "list_windows" }],
    });
    await expect(pendingCall).resolves.toEqual([{ name: "list_windows" }]);
  });

  it("fails closed when the parent channel is already gone", async () => {
    mocks.postResult = false;
    await expect(forwardComputerUseListTools("session-a", 5_000)).rejects.toThrow(
      /parent channel is closed/u,
    );
  });
});

describe("forwarded calls never replay", () => {
  it("surfaces the host result", async () => {
    const pendingCall = forwardComputerUseCall("session-a", "click", { x: 1 }, 5_000);
    const sent = mocks.posted[0]!;
    respond({
      type: "mcp:computer-use-response",
      requestId: sent.requestId,
      ok: true,
      result: { text: "clicked", isError: false },
    });
    await expect(pendingCall).resolves.toEqual({ text: "clicked", isError: false });
  });

  it("marks an unknown outcome instead of inviting a retry", async () => {
    const pendingCall = forwardComputerUseCall("session-a", "click", {}, 5_000);
    const sent = mocks.posted[0]!;
    respond({
      type: "mcp:computer-use-response",
      requestId: sent.requestId,
      ok: false,
      outcomeUnknown: true,
      error: "transport dropped",
    });
    await expect(pendingCall).rejects.toThrow(/outcome is unknown/u);
    await expect(pendingCall).rejects.toThrow(/do not repeat it/u);
  });

  it("times out once and sends exactly one request", async () => {
    vi.useFakeTimers();
    const pendingCall = forwardComputerUseCall("session-a", "click", {}, 1_000);
    const assertion = expect(pendingCall).rejects.toThrow(/outcome is unknown/u);
    vi.advanceTimersByTime(1_001);
    await assertion;
    expect(mocks.posted).toHaveLength(1);
  });

  it("ignores a response that arrives after the timeout", async () => {
    vi.useFakeTimers();
    const pendingCall = forwardComputerUseCall("session-a", "click", {}, 1_000);
    const sent = mocks.posted[0]!;
    const assertion = expect(pendingCall).rejects.toThrow(/timed out/u);
    vi.advanceTimersByTime(1_001);
    await assertion;
    
    expect(() =>
      respond({ type: "mcp:computer-use-response", requestId: sent.requestId, ok: true }),
    ).not.toThrow();
  });
});
