












import {
  createDecipheriv,
  createPublicKey,
  diffieHellman,
  generateKeyPairSync,
  hkdfSync,
  randomBytes,
  type KeyObject,
} from "node:crypto";
import type { SecretSlotHandle } from "../../../../../packages/contracts/terminal-session.js";
import { SecretError } from "./secret-errors.js";
import type { SlotVault } from "./slot-vault.js";

export const SECURITY_ASK_ALG = "ECDH-P256-HKDF-SHA256-AES-256-GCM" as const;
export const SECURITY_ASK_HKDF_INFO = "terminal-use/v1";
export const SECURITY_ASK_CURVE = "prime256v1";

const AES_GCM_IV_BYTES = 12;
const AES_GCM_TAG_BYTES = 16;
const AES_KEY_BYTES = 32;
const BASE64_PATTERN = /^[A-Za-z0-9+/]+={0,2}$/;






export type SecurityAskKind =
  | "credential"
  | "prompt"
  | "password"
  | "passphrase"
  | "token"
  | "otp"
  | "username"
  | "confirm";

const SECURITY_ASK_KINDS: ReadonlySet<string> = new Set<SecurityAskKind>([
  "credential",
  "prompt",
  "password",
  "passphrase",
  "token",
  "otp",
  "username",
  "confirm",
]);

export interface CreateFormInput {
  sessionId: string;
  
  slotId: string;
  label: string;
  kind?: SecurityAskKind;
}


export interface SecurityAskForm {
  formId: string;
  revision: number;
  alg: typeof SECURITY_ASK_ALG;
  publicKeySpkiB64: string;
  expiresAt: string;
}

export interface SealAndAnswerInput {
  formId: string;
  sessionId: string;
  ivB64: string;
  ctB64: string;
  
  clientPublicKeyB64: string;
  
  answers?: never;
}

export interface SecurityAsk {
  createForm(input: CreateFormInput): SecurityAskForm;
  sealAndAnswer(input: SealAndAnswerInput): SecretSlotHandle;
  
  clearSession(sessionId: string): number;
  
  sweep(): number;
}

export interface SecurityAskOptions {
  vault: SlotVault;
  
  now?: () => number;
}

interface AskFormRecord {
  formId: string;
  revision: number;
  sessionId: string;
  slotId: string;
  label: string;
  kind: SecurityAskKind;
  
  privateKey: KeyObject;
  publicKeySpkiB64: string;
  expiresAt: number;
}

export function createSecurityAsk(options: SecurityAskOptions): SecurityAsk {
  const { vault } = options;
  const now = options.now ?? (() => Date.now());
  const forms = new Map<string, AskFormRecord>();
  
  const formBySlot = new Map<string, string>();

  function slotKey(sessionId: string, slotId: string): string {
    return `${sessionId}\u0000${slotId}`;
  }

  function forget(form: AskFormRecord): void {
    forms.delete(form.formId);
    const key = slotKey(form.sessionId, form.slotId);
    if (formBySlot.get(key) === form.formId) formBySlot.delete(key);
  }

  function createForm(input: CreateFormInput): SecurityAskForm {
    if (!input || typeof input !== "object") {
      throw new SecretError(
        "INVALID_INPUT",
        "A security.ask form needs { sessionId, slotId, label }.",
      );
    }
    const sessionId = requireText(input.sessionId, "sessionId");
    const slotId = requireText(input.slotId, "slotId");
    const label = requireText(input.label, "label");
    const kind = input.kind ?? "password";
    if (!SECURITY_ASK_KINDS.has(kind)) {
      throw invalidKind(kind);
    }
    
    const slot = vault.view(slotId, sessionId);
    if (slot.answered) {
      throw new SecretError("INVALID_INPUT", `Credential slot ${slotId} already holds a value.`);
    }
    const key = slotKey(sessionId, slotId);
    const previousId = formBySlot.get(key);
    const previous = previousId === undefined ? undefined : forms.get(previousId);
    if (previous) forget(previous);
    const expiresAt = Date.parse(slot.expiresAt);
    const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: SECURITY_ASK_CURVE });
    const formId = `ask_${randomBytes(12).toString("hex")}`;
    const record: AskFormRecord = {
      formId,
      revision: (previous?.revision ?? 0) + 1,
      sessionId,
      slotId,
      label,
      kind,
      privateKey,
      publicKeySpkiB64: Buffer.from(
        publicKey.export({ type: "spki", format: "der" }),
      ).toString("base64"),
      expiresAt,
    };
    forms.set(formId, record);
    formBySlot.set(key, formId);
    return {
      formId,
      revision: record.revision,
      alg: SECURITY_ASK_ALG,
      publicKeySpkiB64: record.publicKeySpkiB64,
      
      expiresAt: new Date(expiresAt).toISOString(),
    };
  }

  function sealAndAnswer(input: SealAndAnswerInput): SecretSlotHandle {
    
    
    const raw = (input ?? {}) as unknown as Record<string, unknown>;
    if (raw.answers !== undefined) {
      throw new SecretError(
        "PLAINTEXT_REJECTED",
        "Plaintext answers are not accepted. Seal { value } with the form's public key and reply with sealedAnswers { ivB64, ctB64 }.",
      );
    }
    const formId = requireText(raw.formId, "formId");
    const sessionId = requireText(raw.sessionId, "sessionId");
    const form = forms.get(formId);
    if (!form) {
      throw new SecretError("SECRET_FORM_UNKNOWN", `Unknown security.ask form ${formId}.`);
    }
    if (form.sessionId !== sessionId) {
      throw new SecretError("SECRET_FOREIGN", `security.ask form ${formId} belongs to another session.`);
    }
    if (now() >= form.expiresAt) {
      forget(form);
      throw new SecretError(
        "SECRET_FORM_EXPIRED",
        `security.ask form ${formId} expired with its credential slot; request a new form.`,
      );
    }
    const iv = decodeBase64(raw.ivB64, "ivB64", formId);
    const sealed = decodeBase64(raw.ctB64, "ctB64", formId);
    const clientPublicKeyB64 = requireText(raw.clientPublicKeyB64, "clientPublicKeyB64");
    if (iv.length !== AES_GCM_IV_BYTES) {
      throw new SecretError(
        "INVALID_INPUT",
        `ivB64 must decode to ${AES_GCM_IV_BYTES} bytes (an AES-GCM nonce).`,
      );
    }
    if (sealed.length <= AES_GCM_TAG_BYTES) {
      throw new SecretError(
        "INVALID_INPUT",
        "ctB64 must carry the AES-GCM ciphertext followed by its 16-byte tag.",
      );
    }
    const answers = openSealed(form, iv, sealed, clientPublicKeyB64);
    const value = answerValue(answers, formId);
    
    const handle = vault.answer(form.slotId, sessionId, value);
    forget(form);
    return handle;
  }

  function openSealed(
    form: AskFormRecord,
    iv: Buffer,
    sealed: Buffer,
    clientPublicKeyB64: string,
  ): string {
    const tag = sealed.subarray(sealed.length - AES_GCM_TAG_BYTES);
    const ciphertext = sealed.subarray(0, sealed.length - AES_GCM_TAG_BYTES);
    try {
      const clientKey = createPublicKey({
        key: Buffer.from(clientPublicKeyB64, "base64"),
        format: "der",
        type: "spki",
      });
      const shared = diffieHellman({ privateKey: form.privateKey, publicKey: clientKey });
      const key = Buffer.from(
        hkdfSync(
          "sha256",
          shared,
          Buffer.from(form.formId, "utf8"),
          Buffer.from(SECURITY_ASK_HKDF_INFO, "utf8"),
          AES_KEY_BYTES,
        ),
      );
      const decipher = createDecipheriv("aes-256-gcm", key, iv);
      decipher.setAuthTag(tag);
      const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
      return plaintext.toString("utf8");
    } catch {
      
      
      throw new SecretError(
        "SECRET_DECRYPT_FAILED",
        `Could not open the sealed answers of form ${form.formId}. The client key, salt or ciphertext does not match this form.`,
      );
    }
  }

  function answerValue(plaintext: string, formId: string): string {
    let parsed: unknown;
    try {
      parsed = JSON.parse(plaintext);
    } catch {
      throw new SecretError(
        "INVALID_INPUT",
        `The sealed answers of form ${formId} are not valid JSON.`,
      );
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new SecretError(
        "INVALID_INPUT",
        `The sealed answers of form ${formId} must be a JSON object { value }.`,
      );
    }
    const value = (parsed as { value?: unknown }).value;
    if (typeof value !== "string" || value.length === 0) {
      throw new SecretError(
        "INVALID_INPUT",
        `The sealed answers of form ${formId} must carry a non-empty string "value".`,
      );
    }
    return value;
  }

  function clearSession(sessionId: string): number {
    const owner = requireText(sessionId, "sessionId");
    let dropped = 0;
    for (const form of [...forms.values()]) {
      if (form.sessionId !== owner) continue;
      forget(form);
      dropped += 1;
    }
    return dropped;
  }

  function sweep(): number {
    const at = now();
    let dropped = 0;
    for (const form of [...forms.values()]) {
      if (at < form.expiresAt) continue;
      forget(form);
      dropped += 1;
    }
    return dropped;
  }

  return { createForm, sealAndAnswer, clearSession, sweep };
}

function invalidKind(kind: unknown): SecretError {
  return new SecretError(
    "INVALID_INPUT",
    `Unknown security.ask kind ${JSON.stringify(kind)}. Use one of: ${[...SECURITY_ASK_KINDS].join(", ")}.`,
  );
}

function requireText(value: unknown, field: string): string {
  if (typeof value !== "string" || !value.trim()) {
    throw new SecretError("INVALID_INPUT", `${field} is required.`);
  }
  return value;
}

function decodeBase64(value: unknown, field: string, formId: string): Buffer {
  if (typeof value !== "string" || !value.length) {
    throw new SecretError(
      "INVALID_INPUT",
      `${field} is required to answer security.ask form ${formId}.`,
    );
  }
  if (!BASE64_PATTERN.test(value) || value.length % 4 !== 0) {
    throw new SecretError("INVALID_INPUT", `${field} must be standard base64.`);
  }
  return Buffer.from(value, "base64");
}
