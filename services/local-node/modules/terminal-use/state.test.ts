import { describe, expect, it } from "vitest";
import { deriveSessionState, IDLE_THRESHOLD_MS, leaseOwnerOf } from "./state.js";

describe("deriveSessionState", () => {
  it("is starting until the first frame, then live", () => {
    expect(deriveSessionState({ recordState: "active", sequence: 0, idleMs: 10_000 })).toBe("starting");
    expect(deriveSessionState({ recordState: "active", sequence: 3, idleMs: 0 })).toBe("live");
  });

  it("turns idle after 800 ms without frames", () => {
    expect(IDLE_THRESHOLD_MS).toBe(800);
    expect(deriveSessionState({ recordState: "active", sequence: 3, idleMs: IDLE_THRESHOLD_MS - 1 })).toBe("live");
    expect(deriveSessionState({ recordState: "active", sequence: 3, idleMs: IDLE_THRESHOLD_MS })).toBe("idle");
  });

  it("reports exited and unconfirmed from the PTY record", () => {
    expect(deriveSessionState({ recordState: "closed", sequence: 9, idleMs: 5 })).toBe("exited");
    expect(deriveSessionState({ recordState: "stopping", sequence: 9, idleMs: 5 })).toBe("exited");
    expect(deriveSessionState({ recordState: "unconfirmed", sequence: 9, idleMs: 5 })).toBe("unconfirmed");
  });

  it("maps a missing lease to none", () => {
    expect(leaseOwnerOf(null)).toBe("none");
    expect(leaseOwnerOf(undefined)).toBe("none");
    expect(leaseOwnerOf({ owner: "human" })).toBe("human");
  });
});
