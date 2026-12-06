












import { randomInt } from "node:crypto";
import type { SecretSlotHandle } from "../../../../../packages/contracts/terminal-session.js";
import { SecretError } from "./secret-errors.js";

export const SLOT_ID_PATTERN = /^slot_[a-z0-9]{8}$/;
export const SLOT_TTL_MS = 10 * 60_000;
export const SLOT_USE_LIMIT = 20;
export const SECRET_MASK = "••••";

const SLOT_ID_PREFIX = "slot_";
const SLOT_ID_ALPHABET = "0123456789abcdefghijklmnopqrstuvwxyz";
const SLOT_ID_LENGTH = 8;
const MAX_SESSION_ID_LENGTH = 200;
const MAX_LABEL_LENGTH = 200;
const MAX_TEXT_LENGTH = 2_000;
const MAX_VALUE_LENGTH = 16 * 1024;

export interface SlotUseWarning {
  slotId: string;
  sessionId: string;
  label: string;
  uses: number;
  useLimit: number;
}

export interface SlotVaultOptions {
  
  now?: () => number;
  
  ttlMs?: number;
  
  useLimit?: number;
  
  onWarn?: (warning: SlotUseWarning) => void;
}

export interface SlotCreateInput {
  sessionId: string;
  label: string;
  
  target?: string;
  description?: string;
}


export interface SecretSlotView extends SecretSlotHandle {
  target?: string;
  description?: string;
  createdAt: string;
  answered: boolean;
  uses: number;
  useLimit: number;
}

export interface SlotResolveResult {
  slotId: string;
  label: string;
  
  value: string;
  uses: number;
  useLimit: number;
  useLimitReached: boolean;
}

export interface SlotWaitOptions {
  
  waitMs?: number;
  signal?: AbortSignal;
}

export interface SlotVault {
  readonly ttlMs: number;
  readonly useLimit: number;
  
  create(input: SlotCreateInput): SecretSlotView;
  
  answer(slotId: string, sessionId: string, value: string): SecretSlotView;
  
  has(slotId: string, sessionId: string): boolean;
  
  view(slotId: string, sessionId: string): SecretSlotView;
  
  resolve(slotId: string, sessionId: string): SlotResolveResult;
  
  waitForAnswer(
    slotId: string,
    sessionId: string,
    options?: SlotWaitOptions,
  ): Promise<SlotResolveResult>;
  
  clearSession(sessionId: string): number;
  
  list(sessionId: string): SecretSlotView[];
  
  values(sessionId: string): string[];
  
  sweep(): number;
}

interface SlotRecord {
  slotId: string;
  sessionId: string;
  label: string;
  target?: string;
  description?: string;
  value: string | null;
  createdAt: number;
  expiresAt: number;
  uses: number;
  waiters: Set<() => void>;
}

export function isSlotId(value: unknown): value is string {
  return typeof value === "string" && SLOT_ID_PATTERN.test(value);
}

export function createSlotVault(options: SlotVaultOptions = {}): SlotVault {
  const now = options.now ?? (() => Date.now());
  const ttlMs = options.ttlMs ?? SLOT_TTL_MS;
  const useLimit = options.useLimit ?? SLOT_USE_LIMIT;
  const onWarn = options.onWarn ?? defaultWarn;
  const slots = new Map<string, SlotRecord>();

  function wake(slot: SlotRecord): void {
    const waiters = [...slot.waiters];
    slot.waiters.clear();
    for (const waiter of waiters) waiter();
  }

  function drop(slot: SlotRecord): void {
    slots.delete(slot.slotId);
    wake(slot);
  }

  function expired(slot: SlotRecord, at: number): boolean {
    return at >= slot.expiresAt;
  }

  function requireSlot(slotId: unknown, sessionId: unknown): SlotRecord {
    if (!isSlotId(slotId)) throw unknownSlot();
    const owner = requireSessionId(sessionId);
    const slot = slots.get(slotId);
    if (!slot) throw unknownSlot();
    if (slot.sessionId !== owner) throw foreignSlot(slotId);
    if (expired(slot, now())) {
      drop(slot);
      throw new SecretError(
        "SECRET_EXPIRED",
        `Credential slot ${slotId} expired after ${Math.round(ttlMs / 60_000)} idle minutes.`,
      );
    }
    return slot;
  }

  function viewOf(slot: SlotRecord): SecretSlotView {
    const view: SecretSlotView = {
      slotId: slot.slotId,
      masked: SECRET_MASK,
      label: slot.label,
      createdAt: new Date(slot.createdAt).toISOString(),
      expiresAt: new Date(slot.expiresAt).toISOString(),
      answered: slot.value !== null,
      uses: slot.uses,
      useLimit,
    };
    if (slot.target !== undefined) view.target = slot.target;
    if (slot.description !== undefined) view.description = slot.description;
    return view;
  }

  function create(input: SlotCreateInput): SecretSlotView {
    if (!input || typeof input !== "object") {
      throw new SecretError("INVALID_INPUT", "A credential slot needs { sessionId, label }.");
    }
    const sessionId = requireSessionId(input.sessionId);
    const label = requireLabel(input.label);
    const target = optionalText(input.target, "target");
    const description = optionalText(input.description, "description");
    const at = now();
    const slot: SlotRecord = {
      slotId: newSlotId(),
      sessionId,
      label,
      value: null,
      createdAt: at,
      expiresAt: at + ttlMs,
      uses: 0,
      waiters: new Set(),
    };
    if (target !== undefined) slot.target = target;
    if (description !== undefined) slot.description = description;
    slots.set(slot.slotId, slot);
    return viewOf(slot);
  }

  function newSlotId(): string {
    for (;;) {
      let id = SLOT_ID_PREFIX;
      for (let index = 0; index < SLOT_ID_LENGTH; index += 1) {
        id += SLOT_ID_ALPHABET[randomInt(SLOT_ID_ALPHABET.length)];
      }
      if (!slots.has(id)) return id;
    }
  }

  function answer(slotId: string, sessionId: string, value: string): SecretSlotView {
    const slot = requireSlot(slotId, sessionId);
    if (typeof value !== "string") {
      throw new SecretError("INVALID_INPUT", "A credential value must be a string.");
    }
    if (value.length === 0) {
      throw new SecretError("INVALID_INPUT", "A credential value must not be empty.");
    }
    if (value.length > MAX_VALUE_LENGTH) {
      throw new SecretError(
        "INVALID_INPUT",
        `A credential value must be at most ${MAX_VALUE_LENGTH} characters.`,
      );
    }
    slot.value = value;
    slot.expiresAt = now() + ttlMs;
    wake(slot);
    return viewOf(slot);
  }

  function has(slotId: string, sessionId: string): boolean {
    if (!isSlotId(slotId)) return false;
    const owner = requireSessionId(sessionId);
    const slot = slots.get(slotId);
    if (!slot) return false;
    if (slot.sessionId !== owner) throw foreignSlot(slotId);
    if (expired(slot, now())) {
      drop(slot);
      return false;
    }
    return slot.value !== null;
  }

  function view(slotId: string, sessionId: string): SecretSlotView {
    return viewOf(requireSlot(slotId, sessionId));
  }

  function resolve(slotId: string, sessionId: string): SlotResolveResult {
    const slot = requireSlot(slotId, sessionId);
    if (slot.value === null) {
      throw new SecretError(
        "SECRET_REQUIRED",
        `Credential slot ${slot.slotId} has not been answered yet.`,
      );
    }
    slot.uses += 1;
    slot.expiresAt = now() + ttlMs;
    if (slot.uses === useLimit) {
      onWarn({
        slotId: slot.slotId,
        sessionId: slot.sessionId,
        label: slot.label,
        uses: slot.uses,
        useLimit,
      });
    }
    return {
      slotId: slot.slotId,
      label: slot.label,
      value: slot.value,
      uses: slot.uses,
      useLimit,
      useLimitReached: slot.uses >= useLimit,
    };
  }

  async function waitForAnswer(
    slotId: string,
    sessionId: string,
    waitOptions: SlotWaitOptions = {},
  ): Promise<SlotResolveResult> {
    const waitMs = Math.max(0, waitOptions.waitMs ?? 0);
    
    
    
    const deadline = Date.now() + waitMs;
    for (;;) {
      const slot = requireSlot(slotId, sessionId);
      if (slot.value !== null) return resolve(slotId, sessionId);
      const remaining = deadline - Date.now();
      if (remaining <= 0) {
        throw new SecretError(
          "SECRET_REQUIRED",
          `Credential slot ${slot.slotId} has not been answered yet.`,
        );
      }
      await waitForWake(slot, remaining, waitOptions.signal);
    }
  }

  function clearSession(sessionId: string): number {
    const owner = requireSessionId(sessionId);
    let dropped = 0;
    for (const slot of [...slots.values()]) {
      if (slot.sessionId !== owner) continue;
      drop(slot);
      dropped += 1;
    }
    return dropped;
  }

  function list(sessionId: string): SecretSlotView[] {
    const owner = requireSessionId(sessionId);
    const at = now();
    const views: SecretSlotView[] = [];
    for (const slot of [...slots.values()]) {
      if (slot.sessionId !== owner) continue;
      if (expired(slot, at)) {
        drop(slot);
        continue;
      }
      views.push(viewOf(slot));
    }
    return views;
  }

  function values(sessionId: string): string[] {
    const owner = requireSessionId(sessionId);
    const at = now();
    const collected: string[] = [];
    for (const slot of slots.values()) {
      if (slot.sessionId !== owner) continue;
      if (expired(slot, at)) continue;
      if (slot.value !== null) collected.push(slot.value);
    }
    return collected;
  }

  function sweep(): number {
    const at = now();
    let dropped = 0;
    for (const slot of [...slots.values()]) {
      if (!expired(slot, at)) continue;
      drop(slot);
      dropped += 1;
    }
    return dropped;
  }

  return {
    ttlMs,
    useLimit,
    create,
    answer,
    has,
    view,
    resolve,
    waitForAnswer,
    clearSession,
    list,
    values,
    sweep,
  };
}


function waitForWake(
  slot: SlotRecord,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<void> {
  return new Promise<void>((resolveWait, rejectWait) => {
    if (signal?.aborted) {
      rejectWait(signal.reason ?? new Error("Credential wait aborted."));
      return;
    }
    let settled = false;
    const timer = setTimeout(() => finish(), timeoutMs);
    const onAbort = (): void =>
      finish(signal?.reason ?? new Error("Credential wait aborted."));
    function finish(reason?: unknown): void {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      slot.waiters.delete(finish);
      signal?.removeEventListener("abort", onAbort);
      if (reason === undefined) resolveWait();
      else rejectWait(reason);
    }
    slot.waiters.add(finish);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function defaultWarn(warning: SlotUseWarning): void {
  console.warn(
    `[terminal-use] credential slot ${warning.slotId} (session ${warning.sessionId}) has been used ${warning.uses} times, at the ${warning.useLimit}-use limit; it stays in memory until it expires or the session ends.`,
  );
}

function unknownSlot(): SecretError {
  return new SecretError("SECRET_UNKNOWN", "Unknown credential slot.");
}

function foreignSlot(slotId: string): SecretError {
  return new SecretError("SECRET_FOREIGN", `Credential slot ${slotId} belongs to another session.`);
}

function requireSessionId(sessionId: unknown): string {
  if (typeof sessionId !== "string" || !sessionId.trim()) {
    throw new SecretError("INVALID_INPUT", "A credential slot needs a sessionId.");
  }
  if (sessionId.length > MAX_SESSION_ID_LENGTH) {
    throw new SecretError(
      "INVALID_INPUT",
      `sessionId must be at most ${MAX_SESSION_ID_LENGTH} characters.`,
    );
  }
  return sessionId;
}

function requireLabel(label: unknown): string {
  if (typeof label !== "string" || !label.trim()) {
    throw new SecretError(
      "INVALID_INPUT",
      "A credential slot needs a label so the model can refer to it.",
    );
  }
  if (label.length > MAX_LABEL_LENGTH) {
    throw new SecretError("INVALID_INPUT", `label must be at most ${MAX_LABEL_LENGTH} characters.`);
  }
  return label;
}

function optionalText(value: unknown, field: string): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string") {
    throw new SecretError("INVALID_INPUT", `${field} must be a string.`);
  }
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  if (trimmed.length > MAX_TEXT_LENGTH) {
    throw new SecretError("INVALID_INPUT", `${field} must be at most ${MAX_TEXT_LENGTH} characters.`);
  }
  return trimmed;
}
