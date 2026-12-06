import { describe, expect, it } from "vitest";
import { SecretError } from "./secret-errors.js";
import {
  createSlotVault,
  SLOT_ID_PATTERN,
  SLOT_TTL_MS,
  SLOT_USE_LIMIT,
  type SlotUseWarning,
} from "./slot-vault.js";

function clock(start = 1_700_000_000_000) {
  let current = start;
  return {
    now: () => current,
    advance(ms: number) {
      current += ms;
    },
  };
}


function codeOf(run: () => unknown): string {
  try {
    run();
  } catch (error) {
    return error instanceof SecretError ? error.code : `unexpected:${String(error)}`;
  }
  return "no-error";
}

describe("credential slot vault", () => {
  it("reserves a slot the model can name but not read", () => {
    const vault = createSlotVault({ now: clock().now });
    const slot = vault.create({ sessionId: "s1", label: "ops@web-01 password", target: "ops@web-01" });

    expect(slot.slotId).toMatch(SLOT_ID_PATTERN);
    expect(slot.masked).toBe("••••");
    expect(slot.label).toBe("ops@web-01 password");
    expect(slot.target).toBe("ops@web-01");
    expect(slot.answered).toBe(false);
    expect(slot.uses).toBe(0);
    expect(slot.useLimit).toBe(SLOT_USE_LIMIT);
    expect(vault.has(slot.slotId, "s1")).toBe(false);
    expect(vault.list("s1").map((entry) => entry.slotId)).toEqual([slot.slotId]);
  });

  it("hands the value out on resolve and counts the use", () => {
    const vault = createSlotVault({ now: clock().now });
    const slot = vault.create({ sessionId: "s1", label: "db password" });
    vault.answer(slot.slotId, "s1", "hunter2");

    expect(vault.has(slot.slotId, "s1")).toBe(true);
    const first = vault.resolve(slot.slotId, "s1");
    expect(first).toMatchObject({ slotId: slot.slotId, value: "hunter2", uses: 1, useLimitReached: false });
    expect(vault.resolve(slot.slotId, "s1").uses).toBe(2);
  });

  it("keeps the value out of every handle it produces", () => {
    const vault = createSlotVault({ now: clock().now });
    const secret = "correct horse battery staple";
    const slot = vault.create({ sessionId: "s1", label: "passphrase" });
    vault.answer(slot.slotId, "s1", secret);

    const handles = JSON.stringify({ slot: vault.view(slot.slotId, "s1"), list: vault.list("s1") });
    expect(handles).not.toContain(secret);
    expect(handles).not.toContain("value");
    expect(handles).toContain("••••");
  });

  it("raises SECRET_REQUIRED while nobody has answered", () => {
    const vault = createSlotVault({ now: clock().now });
    const slot = vault.create({ sessionId: "s1", label: "password" });
    expect(codeOf(() => vault.resolve(slot.slotId, "s1"))).toBe("SECRET_REQUIRED");
  });

  it("expires an unused slot after the idle TTL", () => {
    const time = clock();
    const vault = createSlotVault({ now: time.now });
    const slot = vault.create({ sessionId: "s1", label: "password" });
    vault.answer(slot.slotId, "s1", "hunter2");

    time.advance(SLOT_TTL_MS - 1);
    expect(vault.resolve(slot.slotId, "s1").value).toBe("hunter2");

    time.advance(SLOT_TTL_MS);
    expect(codeOf(() => vault.resolve(slot.slotId, "s1"))).toBe("SECRET_EXPIRED");
    expect(vault.list("s1")).toEqual([]);
  });

  it("refreshes the TTL on every use", () => {
    const time = clock();
    const vault = createSlotVault({ now: time.now });
    const slot = vault.create({ sessionId: "s1", label: "password" });
    vault.answer(slot.slotId, "s1", "hunter2");

    for (let use = 0; use < 4; use += 1) {
      time.advance(SLOT_TTL_MS - 60_000);
      expect(vault.resolve(slot.slotId, "s1").uses).toBe(use + 1);
    }
  });

  it("rejects a slot referenced by another session", () => {
    const vault = createSlotVault({ now: clock().now });
    const slot = vault.create({ sessionId: "s1", label: "password" });
    vault.answer(slot.slotId, "s1", "hunter2");

    expect(codeOf(() => vault.resolve(slot.slotId, "s2"))).toBe("SECRET_FOREIGN");
    expect(codeOf(() => vault.answer(slot.slotId, "s2", "attacker"))).toBe("SECRET_FOREIGN");
    expect(codeOf(() => vault.view(slot.slotId, "s2"))).toBe("SECRET_FOREIGN");
    expect(codeOf(() => vault.has(slot.slotId, "s2"))).toBe("SECRET_FOREIGN");
    expect(vault.list("s2")).toEqual([]);
    expect(vault.resolve(slot.slotId, "s1").value).toBe("hunter2");
  });

  it("reports an unknown slot and a malformed slot id alike", () => {
    const vault = createSlotVault({ now: clock().now });
    expect(codeOf(() => vault.resolve("slot_00000000", "s1"))).toBe("SECRET_UNKNOWN");
    expect(codeOf(() => vault.resolve("slot_NOT_A_SLOT", "s1"))).toBe("SECRET_UNKNOWN");
    expect(vault.has("slot_00000000", "s1")).toBe(false);
  });

  it("drops every slot of a session on close and leaves others alone", () => {
    const vault = createSlotVault({ now: clock().now });
    const first = vault.create({ sessionId: "s1", label: "password" });
    const second = vault.create({ sessionId: "s1", label: "token" });
    const other = vault.create({ sessionId: "s2", label: "password" });
    vault.answer(first.slotId, "s1", "hunter2");

    expect(vault.clearSession("s1")).toBe(2);
    expect(vault.list("s1")).toEqual([]);
    expect(vault.values("s1")).toEqual([]);
    expect(codeOf(() => vault.resolve(first.slotId, "s1"))).toBe("SECRET_UNKNOWN");
    expect(codeOf(() => vault.resolve(second.slotId, "s1"))).toBe("SECRET_UNKNOWN");
    expect(vault.list("s2").map((entry) => entry.slotId)).toEqual([other.slotId]);
    expect(vault.clearSession("s1")).toBe(0);
  });

  it("warns once when a slot reaches the use limit and keeps serving", () => {
    const warnings: SlotUseWarning[] = [];
    const vault = createSlotVault({ now: clock().now, onWarn: (warning) => warnings.push(warning) });
    const slot = vault.create({ sessionId: "s1", label: "password" });
    vault.answer(slot.slotId, "s1", "hunter2");

    for (let use = 1; use < SLOT_USE_LIMIT; use += 1) {
      expect(vault.resolve(slot.slotId, "s1").useLimitReached).toBe(false);
    }
    const atLimit = vault.resolve(slot.slotId, "s1");
    expect(atLimit).toMatchObject({ uses: SLOT_USE_LIMIT, useLimitReached: true });
    expect(warnings).toEqual([
      { slotId: slot.slotId, sessionId: "s1", label: "password", uses: SLOT_USE_LIMIT, useLimit: SLOT_USE_LIMIT },
    ]);
    expect(warnings[0]).not.toHaveProperty("value");

    expect(vault.resolve(slot.slotId, "s1").useLimitReached).toBe(true);
    expect(warnings).toHaveLength(1);
  });

  it("collects values for the redactor, ignoring pending and expired slots", () => {
    const time = clock();
    const vault = createSlotVault({ now: time.now });
    const live = vault.create({ sessionId: "s1", label: "password" });
    vault.create({ sessionId: "s1", label: "token" });
    const stale = vault.create({ sessionId: "s1", label: "passphrase" });
    const foreign = vault.create({ sessionId: "s2", label: "password" });
    vault.answer(live.slotId, "s1", "hunter2");
    vault.answer(stale.slotId, "s1", "old-secret");
    vault.answer(foreign.slotId, "s2", "other-session");

    expect(vault.values("s1").sort()).toEqual(["hunter2", "old-secret"]);

    
    time.advance(SLOT_TTL_MS - 1);
    expect(vault.resolve(live.slotId, "s1").value).toBe("hunter2");
    time.advance(2);

    expect(vault.values("s1")).toEqual(["hunter2"]);
    expect(vault.values("s2")).toEqual([]);
    expect(vault.sweep()).toBe(3);
    expect(vault.list("s1").map((entry) => entry.slotId)).toEqual([live.slotId]);
  });

  it("waits for an answer that arrives inside the budget", async () => {
    const vault = createSlotVault();
    const slot = vault.create({ sessionId: "s1", label: "password" });
    const waiting = vault.waitForAnswer(slot.slotId, "s1", { waitMs: 500 });
    setTimeout(() => vault.answer(slot.slotId, "s1", "hunter2"), 10);
    await expect(waiting).resolves.toMatchObject({ value: "hunter2", uses: 1 });
  });

  it("stops waiting after the budget with SECRET_REQUIRED", async () => {
    const vault = createSlotVault();
    const slot = vault.create({ sessionId: "s1", label: "password" });
    await expect(vault.waitForAnswer(slot.slotId, "s1", { waitMs: 20 })).rejects.toMatchObject({
      code: "SECRET_REQUIRED",
    });
    await expect(vault.waitForAnswer(slot.slotId, "s1")).rejects.toMatchObject({
      code: "SECRET_REQUIRED",
    });
  });

  it("stops waiting when the session closes", async () => {
    const vault = createSlotVault();
    const slot = vault.create({ sessionId: "s1", label: "password" });
    const waiting = vault.waitForAnswer(slot.slotId, "s1", { waitMs: 5_000 });
    setTimeout(() => vault.clearSession("s1"), 5);
    await expect(waiting).rejects.toMatchObject({ code: "SECRET_UNKNOWN" });
  });

  it("bounds the wait with wall-clock time, not the injectable TTL clock", async () => {
    
    const vault = createSlotVault({ now: () => 1_700_000_000_000 });
    const slot = vault.create({ sessionId: "s1", label: "password" });
    const started = Date.now();
    await expect(vault.waitForAnswer(slot.slotId, "s1", { waitMs: 20 })).rejects.toMatchObject({
      code: "SECRET_REQUIRED",
    });
    expect(Date.now() - started).toBeLessThan(1_000);
  });

  it("rejects malformed input instead of storing a blank secret", () => {
    const vault = createSlotVault({ now: clock().now });
    expect(codeOf(() => vault.create({ sessionId: "", label: "password" }))).toBe("INVALID_INPUT");
    expect(codeOf(() => vault.create({ sessionId: "s1", label: "   " }))).toBe("INVALID_INPUT");
    const slot = vault.create({ sessionId: "s1", label: "password" });
    expect(codeOf(() => vault.answer(slot.slotId, "s1", ""))).toBe("INVALID_INPUT");
    expect(codeOf(() => vault.answer(slot.slotId, "s1", "x".repeat(20_000)))).toBe("INVALID_INPUT");
    expect(vault.has(slot.slotId, "s1")).toBe(false);
  });
});
