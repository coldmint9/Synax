import { describe, expect, it } from "vitest";
import {
  findPlaceholders,
  hasPlaceholders,
  resolvePlaceholders,
  type PlaceholderDeps,
} from "./placeholder.js";
import { SecretError } from "./secret-errors.js";
import { createSlotVault, SLOT_TTL_MS } from "./slot-vault.js";

function clock(start = 1_700_000_000_000) {
  let current = start;
  return {
    now: () => current,
    advance(ms: number) {
      current += ms;
    },
  };
}

function setup() {
  const time = clock();
  const vault = createSlotVault({ now: time.now, onWarn: () => {} });
  const deps: PlaceholderDeps = { sessionId: "s1", vault };
  return { time, vault, deps };
}

describe("{{secret:slot_xxxxxxxx}} substitution", () => {
  it("finds the slots an input refers to, once each, in order", () => {
    const input = "a {{secret:slot_aaaaaaaa}} b {{secret:slot_bbbbbbbb}} c {{secret:slot_aaaaaaaa}}";
    expect(findPlaceholders(input)).toEqual(["slot_aaaaaaaa", "slot_bbbbbbbb"]);
    expect(hasPlaceholders(input)).toBe(true);
    expect(hasPlaceholders("echo hello")).toBe(false);
  });

  it("replaces a slot with its value", async () => {
    const { vault, deps } = setup();
    const slot = vault.create({ sessionId: "s1", label: "ops@web-01 password" });
    vault.answer(slot.slotId, "s1", "hunter2");

    const command = `printf '%s\\n' '{{secret:${slot.slotId}}}' | sudo -S whoami`;
    await expect(resolvePlaceholders(command, deps)).resolves.toBe(
      "printf '%s\\n' 'hunter2' | sudo -S whoami",
    );
  });

  it("resolves several slots and counts one use per distinct slot", async () => {
    const { vault, deps } = setup();
    const password = vault.create({ sessionId: "s1", label: "password" });
    const token = vault.create({ sessionId: "s1", label: "token" });
    vault.answer(password.slotId, "s1", "hunter2");
    vault.answer(token.slotId, "s1", "sk-live-42");

    const command = `${"{{secret:"}${password.slotId}}} ${"{{secret:"}${password.slotId}}} ${"{{secret:"}${token.slotId}}}`;
    await expect(resolvePlaceholders(command, deps)).resolves.toBe("hunter2 hunter2 sk-live-42");
    expect(vault.view(password.slotId, "s1").uses).toBe(1);
    expect(vault.view(token.slotId, "s1").uses).toBe(1);
  });

  it("leaves input without placeholders byte-identical", async () => {
    const { deps } = setup();
    const input = "ls -la {{secret:SLOT_AAAAAAAA}} {{secret:slot_short}} {{ secret:slot_aaaaaaaa }}";
    await expect(resolvePlaceholders(input, deps)).resolves.toBe(input);
    await expect(resolvePlaceholders("", deps)).resolves.toBe("");
  });

  it("rejects an unknown slot", async () => {
    const { deps } = setup();
    await expect(resolvePlaceholders("echo {{secret:slot_00000000}}", deps)).rejects.toMatchObject({
      code: "SECRET_UNKNOWN",
    });
  });

  it("rejects a slot owned by another session", async () => {
    const { vault } = setup();
    const slot = vault.create({ sessionId: "s2", label: "password" });
    vault.answer(slot.slotId, "s2", "hunter2");

    await expect(
      resolvePlaceholders(`echo {{secret:${slot.slotId}}}`, { sessionId: "s1", vault }),
    ).rejects.toMatchObject({ code: "SECRET_FOREIGN" });
  });

  it("rejects an expired slot", async () => {
    const { time, vault, deps } = setup();
    const slot = vault.create({ sessionId: "s1", label: "password" });
    vault.answer(slot.slotId, "s1", "hunter2");
    time.advance(SLOT_TTL_MS + 1);

    await expect(resolvePlaceholders(`echo {{secret:${slot.slotId}}}`, deps)).rejects.toMatchObject({
      code: "SECRET_EXPIRED",
    });
  });

  it("rejects an unanswered slot when there is no wait budget", async () => {
    const { vault, deps } = setup();
    const slot = vault.create({ sessionId: "s1", label: "password" });

    await expect(resolvePlaceholders(`echo {{secret:${slot.slotId}}}`, deps)).rejects.toMatchObject({
      code: "SECRET_REQUIRED",
    });
    await expect(
      resolvePlaceholders(`echo {{secret:${slot.slotId}}}`, deps, { waitMs: 0 }),
    ).rejects.toMatchObject({ code: "SECRET_REQUIRED" });
  });

  it("waits for the answer when a budget is given", async () => {
    const { vault, deps } = setup();
    const slot = vault.create({ sessionId: "s1", label: "password" });
    setTimeout(() => vault.answer(slot.slotId, "s1", "hunter2"), 10);

    await expect(
      resolvePlaceholders(`sshpass -p {{secret:${slot.slotId}}} ssh ops@web-01`, deps, { waitMs: 500 }),
    ).resolves.toBe("sshpass -p hunter2 ssh ops@web-01");
  });

  it("gives up with SECRET_REQUIRED when the budget runs out", async () => {
    const { vault, deps } = setup();
    const slot = vault.create({ sessionId: "s1", label: "password" });

    await expect(
      resolvePlaceholders(`echo {{secret:${slot.slotId}}}`, deps, { waitMs: 20 }),
    ).rejects.toMatchObject({ code: "SECRET_REQUIRED" });
  });

  it("shares one wait budget across the input's pending slots", async () => {
    const { vault, deps } = setup();
    const first = vault.create({ sessionId: "s1", label: "password" });
    const second = vault.create({ sessionId: "s1", label: "token" });

    const started = Date.now();
    await expect(
      resolvePlaceholders(
        `echo {{secret:${first.slotId}}} {{secret:${second.slotId}}}`,
        deps,
        { waitMs: 40 },
      ),
    ).rejects.toMatchObject({ code: "SECRET_REQUIRED" });
    
    expect(Date.now() - started).toBeLessThan(70);
  });

  it("surfaces the typed error for a slot dropped by session close", async () => {
    const { vault, deps } = setup();
    const slot = vault.create({ sessionId: "s1", label: "password" });
    vault.clearSession("s1");

    await expect(resolvePlaceholders(`echo {{secret:${slot.slotId}}}`, deps)).rejects.toBeInstanceOf(
      SecretError,
    );
  });
});
