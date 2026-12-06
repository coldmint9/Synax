import {
  createCipheriv,
  createPublicKey,
  diffieHellman,
  generateKeyPairSync,
  hkdfSync,
  randomBytes,
  type KeyObject,
} from "node:crypto";
import { describe, expect, it } from "vitest";
import { SecretError } from "./secret-errors.js";
import {
  createSecurityAsk,
  SECURITY_ASK_ALG,
  SECURITY_ASK_HKDF_INFO,
  type SecurityAskForm,
  type SealAndAnswerInput,
} from "./security-ask.js";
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

function codeOf(run: () => unknown): string {
  try {
    run();
  } catch (error) {
    return error instanceof SecretError ? error.code : `unexpected:${String(error)}`;
  }
  return "no-error";
}

interface ClientKeypair {
  privateKey: KeyObject;
  publicKeyB64: string;
}

function clientKeypair(): ClientKeypair {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  return {
    privateKey,
    publicKeyB64: Buffer.from(publicKey.export({ type: "spki", format: "der" })).toString("base64"),
  };
}


function seal(
  form: SecurityAskForm,
  answers: unknown,
  sessionId = "s1",
): SealAndAnswerInput {
  const keypair = clientKeypair();
  const hostKey = createPublicKey({
    key: Buffer.from(form.publicKeySpkiB64, "base64"),
    format: "der",
    type: "spki",
  });
  const shared = diffieHellman({ privateKey: keypair.privateKey, publicKey: hostKey });
  const key = Buffer.from(
    hkdfSync(
      "sha256",
      shared,
      Buffer.from(form.formId, "utf8"),
      Buffer.from(SECURITY_ASK_HKDF_INFO, "utf8"),
      32,
    ),
  );
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const ciphertext = Buffer.concat([
    cipher.update(JSON.stringify(answers), "utf8"),
    cipher.final(),
  ]);
  return {
    formId: form.formId,
    sessionId,
    ivB64: iv.toString("base64"),
    ctB64: Buffer.concat([ciphertext, cipher.getAuthTag()]).toString("base64"),
    clientPublicKeyB64: keypair.publicKeyB64,
  };
}

function setup(options: { useLimit?: number } = {}) {
  const time = clock();
  const vault = createSlotVault({
    now: time.now,
    onWarn: () => {},
    ...(options.useLimit === undefined ? {} : { useLimit: options.useLimit }),
  });
  const ask = createSecurityAsk({ vault, now: time.now });
  return { time, vault, ask };
}

describe("encrypted security.ask form", () => {
  it("mints a per-form P-256 key and publishes only the public half", () => {
    const { vault, ask } = setup();
    const first = vault.create({ sessionId: "s1", label: "ops@web-01 password", target: "ops@web-01" });
    const second = vault.create({ sessionId: "s1", label: "db password" });

    const firstForm = ask.createForm({ sessionId: "s1", slotId: first.slotId, label: first.label, kind: "password" });
    const secondForm = ask.createForm({ sessionId: "s1", slotId: second.slotId, label: second.label, kind: "token" });

    expect(firstForm.alg).toBe(SECURITY_ASK_ALG);
    expect(firstForm.alg).toBe("ECDH-P256-HKDF-SHA256-AES-256-GCM");
    expect(firstForm.formId).toMatch(/^ask_[0-9a-f]{24}$/);
    expect(firstForm.revision).toBe(1);
    expect(firstForm.expiresAt).toBe(first.expiresAt);
    expect(firstForm.publicKeySpkiB64).not.toBe(secondForm.publicKeySpkiB64);

    const spki = createPublicKey({
      key: Buffer.from(firstForm.publicKeySpkiB64, "base64"),
      format: "der",
      type: "spki",
    });
    expect(spki.asymmetricKeyType).toBe("ec");
    expect(spki.asymmetricKeyDetails?.namedCurve).toBe("prime256v1");
    expect(Object.keys(firstForm).sort()).toEqual(
      ["alg", "expiresAt", "formId", "publicKeySpkiB64", "revision"].sort(),
    );
  });

  it("opens a sealed answer, writes the value into the slot and returns a masked handle", () => {
    const { vault, ask } = setup();
    const slot = vault.create({ sessionId: "s1", label: "ops@web-01 password" });
    const form = ask.createForm({ sessionId: "s1", slotId: slot.slotId, label: slot.label });

    const handle = ask.sealAndAnswer(seal(form, { value: "s3cr3t-pa55" }));

    expect(handle).toMatchObject({ slotId: slot.slotId, masked: "••••", label: "ops@web-01 password" });
    expect(JSON.stringify(handle)).not.toContain("s3cr3t-pa55");
    expect(vault.resolve(slot.slotId, "s1")).toMatchObject({ value: "s3cr3t-pa55", uses: 1 });
  });

  it("rejects a plaintext answers field", () => {
    const { vault, ask } = setup();
    const slot = vault.create({ sessionId: "s1", label: "password" });
    const form = ask.createForm({ sessionId: "s1", slotId: slot.slotId, label: slot.label });

    const plaintext = {
      formId: form.formId,
      sessionId: "s1",
      ivB64: "",
      ctB64: "",
      clientPublicKeyB64: "",
      answers: { value: "hunter2" },
    } as unknown as SealAndAnswerInput;

    expect(codeOf(() => ask.sealAndAnswer(plaintext))).toBe("PLAINTEXT_REJECTED");
    expect(vault.has(slot.slotId, "s1")).toBe(false);
  });

  it("rejects an unknown form id", () => {
    const { vault, ask } = setup();
    const slot = vault.create({ sessionId: "s1", label: "password" });
    ask.createForm({ sessionId: "s1", slotId: slot.slotId, label: slot.label });
    const rotated = clientKeypair();

    expect(
      codeOf(() =>
        ask.sealAndAnswer({
          formId: "ask_ffffffffffffffffffffffff",
          sessionId: "s1",
          ivB64: randomBytes(12).toString("base64"),
          ctB64: randomBytes(32).toString("base64"),
          clientPublicKeyB64: rotated.publicKeyB64,
        }),
      ),
    ).toBe("SECRET_FORM_UNKNOWN");
  });

  it("rejects a form whose slot TTL ran out", () => {
    const { time, vault, ask } = setup();
    const slot = vault.create({ sessionId: "s1", label: "password" });
    const form = ask.createForm({ sessionId: "s1", slotId: slot.slotId, label: slot.label });
    const sealed = seal(form, { value: "s3cr3t" });

    time.advance(SLOT_TTL_MS + 1);

    expect(codeOf(() => ask.sealAndAnswer(sealed))).toBe("SECRET_FORM_EXPIRED");
    
    expect(ask.sweep()).toBe(0);
    const later = vault.create({ sessionId: "s1", label: "password" });
    ask.createForm({ sessionId: "s1", slotId: later.slotId, label: later.label });
    time.advance(SLOT_TTL_MS + 1);
    expect(ask.sweep()).toBe(1);
  });

  it("rejects a form reply from another session", () => {
    const { vault, ask } = setup();
    const slot = vault.create({ sessionId: "s1", label: "password" });
    const form = ask.createForm({ sessionId: "s1", slotId: slot.slotId, label: slot.label });

    expect(
      codeOf(() => ask.sealAndAnswer({ ...seal(form, { value: "s3cr3t" }), sessionId: "s2" })),
    ).toBe("SECRET_FOREIGN");
  });

  it("rejects a payload sealed against a different client key or tampered ciphertext", () => {
    const { vault, ask } = setup();
    const slot = vault.create({ sessionId: "s1", label: "password" });
    const form = ask.createForm({ sessionId: "s1", slotId: slot.slotId, label: slot.label });

    const sealed = seal(form, { value: "s3cr3t" });
    const otherKey = clientKeypair();
    expect(codeOf(() => ask.sealAndAnswer({ ...sealed, clientPublicKeyB64: otherKey.publicKeyB64 }))).toBe(
      "SECRET_DECRYPT_FAILED",
    );

    const tampered = Buffer.from(sealed.ctB64, "base64");
    tampered[0] ^= 0xff;
    expect(codeOf(() => ask.sealAndAnswer({ ...sealed, ctB64: tampered.toString("base64") }))).toBe(
      "SECRET_DECRYPT_FAILED",
    );
    expect(vault.has(slot.slotId, "s1")).toBe(false);
  });

  it("rejects a sealed payload that does not carry a string value", () => {
    const { vault, ask } = setup();
    const slot = vault.create({ sessionId: "s1", label: "password" });
    const form = ask.createForm({ sessionId: "s1", slotId: slot.slotId, label: slot.label });

    expect(codeOf(() => ask.sealAndAnswer(seal(form, { value: 42 })))).toBe("INVALID_INPUT");
    expect(codeOf(() => ask.sealAndAnswer(seal(form, { value: "" })))).toBe("INVALID_INPUT");
    expect(codeOf(() => ask.sealAndAnswer(seal(form, "just-a-string")))).toBe("INVALID_INPUT");
  });

  it("rejects a malformed iv or ciphertext without opening anything", () => {
    const { vault, ask } = setup();
    const slot = vault.create({ sessionId: "s1", label: "password" });
    const form = ask.createForm({ sessionId: "s1", slotId: slot.slotId, label: slot.label });
    const sealed = seal(form, { value: "s3cr3t" });

    expect(codeOf(() => ask.sealAndAnswer({ ...sealed, ivB64: "short" }))).toBe("INVALID_INPUT");
    expect(codeOf(() => ask.sealAndAnswer({ ...sealed, ctB64: "not base64!!" }))).toBe("INVALID_INPUT");
    expect(codeOf(() => ask.sealAndAnswer({ ...sealed, ctB64: randomBytes(8).toString("base64") }))).toBe(
      "INVALID_INPUT",
    );
    expect(codeOf(() => ask.sealAndAnswer({ ...sealed, clientPublicKeyB64: "" }))).toBe("INVALID_INPUT");
  });

  it("burns the form after one successful answer", () => {
    const { vault, ask } = setup();
    const slot = vault.create({ sessionId: "s1", label: "password" });
    const form = ask.createForm({ sessionId: "s1", slotId: slot.slotId, label: slot.label });
    const sealed = seal(form, { value: "s3cr3t" });

    ask.sealAndAnswer(sealed);
    expect(codeOf(() => ask.sealAndAnswer(sealed))).toBe("SECRET_FORM_UNKNOWN");
  });

  it("surfaces an unknown or foreign slot when the form is requested", () => {
    const { vault, ask } = setup();
    const foreign = vault.create({ sessionId: "s2", label: "password" });

    expect(
      codeOf(() => ask.createForm({ sessionId: "s1", slotId: "slot_00000000", label: "password" })),
    ).toBe("SECRET_UNKNOWN");
    expect(
      codeOf(() => ask.createForm({ sessionId: "s1", slotId: foreign.slotId, label: "password" })),
    ).toBe("SECRET_FOREIGN");
  });

  it("supersedes the previous form for a slot and bumps the revision", () => {
    const { vault, ask } = setup();
    const slot = vault.create({ sessionId: "s1", label: "password" });
    const first = ask.createForm({ sessionId: "s1", slotId: slot.slotId, label: slot.label });
    const second = ask.createForm({ sessionId: "s1", slotId: slot.slotId, label: slot.label });

    expect(second.revision).toBe(2);
    expect(second.formId).not.toBe(first.formId);
    expect(codeOf(() => ask.sealAndAnswer(seal(first, { value: "s3cr3t" })))).toBe(
      "SECRET_FORM_UNKNOWN",
    );
    expect(ask.sealAndAnswer(seal(second, { value: "s3cr3t" })).slotId).toBe(slot.slotId);
  });

  it("rejects a form for a slot that already holds a value, and an unknown kind", () => {
    const { vault, ask } = setup();
    const slot = vault.create({ sessionId: "s1", label: "password" });
    vault.answer(slot.slotId, "s1", "s3cr3t");

    expect(codeOf(() => ask.createForm({ sessionId: "s1", slotId: slot.slotId, label: slot.label }))).toBe(
      "INVALID_INPUT",
    );
    const fresh = vault.create({ sessionId: "s1", label: "token" });
    expect(
      codeOf(() =>
        ask.createForm({
          sessionId: "s1",
          slotId: fresh.slotId,
          label: fresh.label,
          kind: "totp" as never,
        }),
      ),
    ).toBe("INVALID_INPUT");
  });

  it("accepts the session view's pending kinds", () => {
    const { vault, ask } = setup();
    const credential = vault.create({ sessionId: "s1", label: "password" });
    const prompt = vault.create({ sessionId: "s1", label: "trust host key" });

    expect(
      ask.createForm({ sessionId: "s1", slotId: credential.slotId, label: credential.label, kind: "credential" })
        .formId,
    ).toMatch(/^ask_/);
    expect(
      ask.createForm({ sessionId: "s1", slotId: prompt.slotId, label: prompt.label, kind: "prompt" }).formId,
    ).toMatch(/^ask_/);
  });

  it("drops a session's forms on close and keeps other sessions' forms", () => {
    const { vault, ask } = setup();
    const first = vault.create({ sessionId: "s1", label: "password" });
    const second = vault.create({ sessionId: "s1", label: "token" });
    const other = vault.create({ sessionId: "s2", label: "password" });
    const firstForm = ask.createForm({ sessionId: "s1", slotId: first.slotId, label: first.label });
    ask.createForm({ sessionId: "s1", slotId: second.slotId, label: second.label });
    const otherForm = ask.createForm({ sessionId: "s2", slotId: other.slotId, label: other.label });

    expect(ask.clearSession("s1")).toBe(2);
    expect(codeOf(() => ask.sealAndAnswer(seal(firstForm, { value: "s3cr3t" })))).toBe(
      "SECRET_FORM_UNKNOWN",
    );
    expect(ask.sealAndAnswer(seal(otherForm, { value: "s2-secret" }, "s2")).slotId).toBe(other.slotId);
    expect(vault.resolve(other.slotId, "s2").value).toBe("s2-secret");
    expect(ask.sweep()).toBe(0);
  });
});
