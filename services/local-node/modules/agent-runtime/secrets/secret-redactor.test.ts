import { describe, expect, it } from "vitest";
import {
  collectSessionValues,
  redact,
  redactSessionText,
  SECRET_REDACTION_MASK,
} from "./secret-redactor.js";
import { createSlotVault } from "./slot-vault.js";

describe("secret redaction", () => {
  it("replaces every occurrence of a value and keeps the rest", () => {
    const text = "login ops@web-01\npassword: hunter2\nretry with hunter2 please";
    expect(redact(text, ["hunter2"])).toBe(
      "login ops@web-01\npassword: ••••\nretry with •••• please",
    );
    expect(SECRET_REDACTION_MASK).toBe("••••");
  });

  it("leaves unrelated text untouched", () => {
    const text = "whoami\nroot\ncd /var/log && ls -la\n";
    expect(redact(text, ["hunter2", "correct horse"])).toBe(text);
    expect(redact(text, [])).toBe(text);
    expect(redact("", ["hunter2"])).toBe("");
  });

  it("masks the longest value first so a suffix cannot leak", () => {
    const text = "value=abcdef and prefix=abcd";
    expect(redact(text, ["abcd", "abcdef"])).toBe("value=•••• and prefix=••••");
    expect(redact(text, ["abcdef", "abcd"])).toBe("value=•••• and prefix=••••");
  });

  it("masks several values and overlapping neighbours in one pass", () => {
    const text = "sshpass -p 'hunter2' ssh ops@web-01; echo hunter2; token=sk-live-42";
    expect(redact(text, ["hunter2", "sk-live-42"])).toBe(
      "sshpass -p '••••' ssh ops@web-01; echo ••••; token=••••",
    );
  });

  it("ignores empty and duplicate values", () => {
    const text = "echo hunter2";
    expect(redact(text, ["", "hunter2", "hunter2"])).toBe("echo ••••");
  });

  it("scrubs a 1 MiB frame without dropping the mask or the surrounding text", () => {
    const secret = "s3cr3t-pa55-phrase";
    const chunk = `line ${"x".repeat(80)} payload\n`;
    const filler = chunk.repeat(Math.ceil((1024 * 1024) / chunk.length));
    const text = `${filler}password: ${secret}\n${filler}again: ${secret}\n${filler}`;
    expect(text.length).toBeGreaterThan(1024 * 1024);

    const started = Date.now();
    const masked = redact(text, [secret]);
    const elapsed = Date.now() - started;

    expect(masked).not.toContain(secret);
    expect(masked).toContain("password: ••••");
    expect(masked.length).toBe(text.length - secret.length * 2 + SECRET_REDACTION_MASK.length * 2);
    expect(elapsed).toBeLessThan(2_000);
  });

  it("masks a repeated secret thousands of times in a large buffer", () => {
    const secret = "T0pSecret!";
    const text = `${secret} `.repeat(5_000);
    const masked = redact(text, [secret]);
    expect(masked).not.toContain(secret);
    expect(masked).toBe(`${SECRET_REDACTION_MASK} `.repeat(5_000));
  });

  it("collects the session's live values, then scrubs with them", () => {
    const vault = createSlotVault({ onWarn: () => {} });
    const password = vault.create({ sessionId: "s1", label: "password", target: "ops@web-01" });
    const token = vault.create({ sessionId: "s1", label: "token" });
    const foreign = vault.create({ sessionId: "s2", label: "password" });
    vault.answer(password.slotId, "s1", "hunter2");
    vault.answer(token.slotId, "s1", "sk-live-42");
    vault.answer(foreign.slotId, "s2", "other-session");

    expect(collectSessionValues(vault, "s1").sort()).toEqual(["hunter2", "sk-live-42"]);
    expect(collectSessionValues(vault, "s2")).toEqual(["other-session"]);

    const frame = "hunter2 sk-live-42 other-session";
    expect(redactSessionText(vault, "s1", frame)).toBe("•••• •••• other-session");
    expect(redactSessionText(vault, "s2", frame)).toBe("hunter2 sk-live-42 ••••");
  });
});
