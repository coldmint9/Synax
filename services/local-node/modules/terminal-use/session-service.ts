import { createHash, randomBytes, randomUUID } from "node:crypto";
import os from "node:os";
import type {
  LeaseOwner,
  SecretSlotHandle,
  TerminalPendingSecret,
  TerminalSessionState,
  TerminalSessionView,
  TerminalTransport,
} from "../../../../packages/contracts/terminal-session.js";
import {
  createSecurityAsk,
  createSlotVault,
  findPlaceholders,
  isSlotId,
  redact,
  resolvePlaceholders,
  SecretError,
  SECRET_MASK,
  type SecurityAsk,
  type SecurityAskForm,
  type SlotVault,
} from "../agent-runtime/secrets/index.js";
import type { terminalManager } from "../../infrastructure/terminals/terminal-manager.js";
import type { WaitResult, WaitUntil } from "../../infrastructure/terminals/terminal-manager.js";
import { canonicalWorkspaceDirectory } from "../project-workspace.js";
import { TerminalUseError, invalidInput, toTerminalUseError } from "./errors.js";
import {
  ABORTED,
  abortable,
  capOutput,
  escapeForPrintfB,
  runCommand,
  RUN_TIMEOUT_LIMITS,
  type RunOptions,
  type RunResult,
} from "./run-semantics.js";
import { SessionRegistry, type RegisteredSession } from "./session-registry.js";
import { deriveSessionState, leaseOwnerOf } from "./state.js";
import { transportProfile } from "./transports/index.js";
import type { TransportOpenInput, TransportProfile } from "./transport-types.js";

export const MAX_WRITE_BYTES = 8 * 1024;
export const MAX_COMMAND_CHARS = 8000;

export const WAIT_TIMEOUT_MAX_MS = 120_000;
export const DEFAULT_WAIT_TIMEOUT_MS = 30_000;
export const DEFAULT_READ_LINES = 200;
export const MAX_READ_LINES = 2000;

export { DEFAULT_RUN_TIMEOUT_MS, MAX_OUTPUT_BYTES, RUN_TIMEOUT_LIMITS } from "./run-semantics.js";
const REQUEST_ID = /^[\w:-]{8,128}$/;




export const DEFAULT_SECRET_WAIT_MS = 15_000;
export const SECRET_KINDS = ["password", "passphrase", "otp"] as const;
export type SecretKind = (typeof SECRET_KINDS)[number];
const MAX_SECRET_LABEL_CHARS = 120;


export type TerminalUseManager = Pick<
  typeof terminalManager,
  "create" | "get" | "read" | "waitFor" | "write" | "resize" | "stop" | "remove" | "setLeaseOwner" | "leaseOf" | "snapshot"
>;


export interface TerminalUseCaller {
  
  sessionId: string | null;
  projectId: string;
  rootId?: string;
  workDir?: string;
}


export type OpenInput = TransportOpenInput;




export type ListItem = Pick<
  TerminalSessionView,
  "sessionId" | "terminalId" | "ownerSessionId" | "title" | "transport" | "state" | "leaseOwner" | "idleMs"
>;
export interface ReadOptions {
  cursor?: number;
  limit?: number;
}
export interface ReadResult {
  lines: string[];
  cursor: number;
  state: TerminalSessionState;
  idleMs: number;
  truncated: boolean;
  reset?: boolean;
}
export interface WriteInput {
  
  data: string;
  requestId?: string;
  
  secretSlot?: string;
  
  signal?: AbortSignal;
}
export interface WriteResult {
  ok: boolean;
  cursor?: number;
  denied?: { reason: "lease-held-by-human" | "lease-held-by-agent" };
}
export interface RunInput {
  command: string;
  timeoutMs?: number;
  expect?: { pattern?: string; idleMs?: number };
  secretSlot?: string;
  signal?: AbortSignal;
}
export interface WaitInput {
  until: WaitUntil;
  timeoutMs?: number;
  signal?: AbortSignal;
}
export type LeaseAction = "take" | "release";

export interface SecretInput {
  kind: SecretKind;
  label?: string;
}

export interface SecretBindResult extends SecretSlotHandle {
  form: SecurityAskForm;
}

export interface SecretAnswerInput {
  formId: string;
  ivB64: string;
  ctB64: string;
  
  clientPublicKeyB64: string;
  answers?: unknown;
}

export interface TerminalUseServiceDependencies {
  manager: TerminalUseManager;
  registry?: SessionRegistry;
  profileFor?: (transport: TerminalTransport) => TransportProfile;
  
  newSessionId?: () => string;
  
  vault?: SlotVault;
  
  securityAsk?: SecurityAsk;
  
  secretWaitMs?: number;
}


interface PendingForm {
  slotId: string;
  label: string;
  form: SecurityAskForm;
}

function canonicalCwd(directory: string): string {
  try {
    return canonicalWorkspaceDirectory(directory);
  } catch (error) {
    throw new TerminalUseError(
      "WORKSPACE_UNAVAILABLE",
      error instanceof Error ? error.message : "Working directory is unavailable.",
      409,
      { cwd: directory },
    );
  }
}

function integer(value: unknown, name: string, min: number, max: number): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max)
    throw invalidInput(`${name} must be an integer between ${min} and ${max}.`);
  return value;
}





export class TerminalUseService {
  private readonly registry: SessionRegistry;
  private readonly inflight = new Map<string, Set<AbortController>>();
  readonly vault: SlotVault;
  private readonly securityAsk: SecurityAsk;
  
  private readonly pendingForms = new Map<string, PendingForm[]>();
  



  private readonly secretTerminals = new Map<string, string>();

  constructor(private readonly deps: TerminalUseServiceDependencies) {
    this.registry = deps.registry ?? new SessionRegistry();
    this.vault = deps.vault ?? createSlotVault();
    this.securityAsk = deps.securityAsk ?? createSecurityAsk({ vault: this.vault });
  }

  private profile(transport: TerminalTransport): TransportProfile {
    return (this.deps.profileFor ?? transportProfile)(transport);
  }

  private infoOf(terminalId: string) {
    try {
      return this.deps.manager.get(terminalId);
    } catch (error) {
      throw toTerminalUseError(error);
    }
  }

  private session(caller: TerminalUseCaller, sessionId: string): RegisteredSession {
    if (typeof sessionId !== "string" || !sessionId) throw invalidInput("sessionId is required.");
    return this.registry.require(sessionId, caller.projectId);
  }

  
  private async view(session: RegisteredSession): Promise<TerminalSessionView> {
    const info = this.infoOf(session.terminalId);
    const probe = await this.deps.manager.waitFor(session.terminalId, { exit: true }, 0);
    const state = deriveSessionState({ recordState: info.state, sequence: probe.cursor, idleMs: probe.idleMs });
    const pending = this.pendingSecretOf(session.sessionId);
    return {
      sessionId: session.sessionId,
      projectId: session.projectId,
      rootId: info.rootId,
      ownerSessionId: info.ownerSessionId,
      transport: session.transport,
      drivability: session.drivability,
      title: info.title,
      subtitle: session.subtitle,
      terminalId: session.terminalId,
      state,
      leaseOwner: leaseOwnerOf(this.deps.manager.leaseOf(session.terminalId)),
      cursor: session.cursor,
      idleMs: probe.idleMs,
      capabilities: this.profile(session.transport).capabilities,
      ...(session.lastCommand ? { lastCommand: session.lastCommand } : {}),
      ...(pending ? { pendingKind: "credential" as const, pendingSecret: pending } : {}),
      createdAt: info.startedAt,
      ...(state === "exited" && info.endedAt ? { endedAt: info.endedAt } : {}),
    };
  }

  private async writable(session: RegisteredSession): Promise<TerminalSessionView> {
    const view = await this.view(session);
    if (view.state === "unconfirmed")
      throw new TerminalUseError(
        "SESSION_UNCONFIRMED",
        "This terminal is read-only history from an earlier host process. Open a new session.",
        409,
      );
    if (view.state === "exited")
      throw new TerminalUseError("SESSION_ENDED", "This terminal has ended. Open a new session.", 409);
    return view;
  }

  




  private pendingSecretOf(sessionId: string): TerminalPendingSecret | undefined {
    const forms = this.pendingForms.get(sessionId);
    if (!forms) return undefined;
    const open = forms.filter((entry) => {
      try {
        return !this.vault.view(entry.slotId, sessionId).answered && Date.parse(entry.form.expiresAt) > Date.now();
      } catch {
        return false;
      }
    });
    if (open.length) this.pendingForms.set(sessionId, open);
    else this.pendingForms.delete(sessionId);
    const newest = open[open.length - 1];
    if (!newest) return undefined;
    return {
      formId: newest.form.formId,
      alg: newest.form.alg,
      publicKeySpkiB64: newest.form.publicKeySpkiB64,
      expiresAt: newest.form.expiresAt,
      label: newest.label,
      masked: SECRET_MASK,
      kind: "credential",
    };
  }

  




  private redactionValues(sessionId: string): string[] {
    let values: string[];
    try {
      values = this.vault.values(sessionId);
    } catch {
      return [];
    }
    const all = new Set(values);
    for (const value of values) all.add(escapeForPrintfB(value));
    return [...all];
  }

  private redactText(sessionId: string, text: string): string {
    if (!text) return text;
    const values = this.redactionValues(sessionId);
    return values.length ? redact(text, values) : text;
  }

  




  redactFrame(terminalId: string, data: string): string {
    const sessionId = this.secretTerminals.get(terminalId);
    return sessionId ? this.redactText(sessionId, data) : data;
  }

  





  private async substitute(
    session: RegisteredSession,
    text: string,
    secretSlot: string | undefined,
    signal: AbortSignal | undefined,
  ): Promise<string> {
    const referenced = findPlaceholders(text);
    try {
      if (secretSlot !== undefined) {
        if (!isSlotId(secretSlot)) throw new SecretError("SECRET_UNKNOWN", "Unknown credential slot.");
        this.vault.view(secretSlot, session.sessionId);
        if (!referenced.includes(secretSlot))
          throw invalidInput(
            `secretSlot ${secretSlot} is not referenced. Put {{secret:${secretSlot}}} where the value belongs.`,
          );
      }
      if (!referenced.length) return text;
      for (const slotId of referenced) this.vault.view(slotId, session.sessionId);
      return await resolvePlaceholders(
        text,
        { sessionId: session.sessionId, vault: this.vault },
        { waitMs: this.deps.secretWaitMs ?? DEFAULT_SECRET_WAIT_MS, ...(signal ? { signal } : {}) },
      );
    } catch (error) {
      if (error instanceof TerminalUseError || error instanceof SecretError) throw toTerminalUseError(error);
      if (signal?.aborted)
        throw new TerminalUseError("SECRET_REQUIRED", "Stopped waiting for the credential: the request was aborted.", 428);
      throw toTerminalUseError(error);
    }
  }

  
  private forgetSecrets(sessionId: string): void {
    this.pendingForms.delete(sessionId);
    for (const [terminalId, owner] of this.secretTerminals) if (owner === sessionId) this.secretTerminals.delete(terminalId);
    try {
      this.securityAsk.clearSession(sessionId);
      this.vault.clearSession(sessionId);
    } catch {
      
    }
  }

  
  private drop(sessionId: string): void {
    this.registry.remove(sessionId);
    this.forgetSecrets(sessionId);
  }

  private track(terminalId: string, controller: AbortController): void {
    const set = this.inflight.get(terminalId) ?? new Set();
    set.add(controller);
    this.inflight.set(terminalId, set);
  }

  private untrack(terminalId: string, controller: AbortController): void {
    const set = this.inflight.get(terminalId);
    set?.delete(controller);
    if (set && !set.size) this.inflight.delete(terminalId);
  }

  
  async open(caller: TerminalUseCaller, input: OpenInput): Promise<TerminalSessionView> {
    if (!caller.projectId) throw invalidInput("projectId is required.");
    const profile = this.profile(input.transport);
    const launch = await profile.build({ ...input, cwd: input.cwd ?? caller.workDir });
    const localCwd = launch.cwd ?? caller.workDir;
    if (!localCwd && (profile.id === "local-shell" || profile.id === "program"))
      throw invalidInput(`cwd is required for transport ${profile.id}.`);
    const cwd = canonicalCwd(localCwd ?? os.tmpdir());
    const digest = createHash("sha256")
      .update(JSON.stringify({ transport: profile.id, target: input.target ?? null, argv: input.argv ?? null, cwd: launch.cwd ?? null }))
      .digest("hex")
      .slice(0, 32);
    const requestKey = `terminal-use:${caller.projectId}:${profile.id}:${digest}`;

    const existing = this.registry.byRequestKey(requestKey);
    if (existing) {
      try {
        this.infoOf(existing.terminalId);
        return await this.view(existing);
      } catch (error) {
        if (toTerminalUseError(error).code !== "SESSION_NOT_FOUND") throw error;
        this.drop(existing.sessionId);
      }
    }

    let info;
    try {
      info = await this.deps.manager.create({
        projectId: caller.projectId,
        rootId: caller.rootId ?? caller.projectId,
        ...(caller.sessionId ? { ownerSessionId: caller.sessionId } : {}),
        cwd,
        kind: "terminal",
        title: launch.title,
        env: launch.env,
        shell: launch.shell,
        shellArgs: launch.shellArgs,
        requestKey,
      });
    } catch (error) {
      throw toTerminalUseError(error);
    }
    const session = this.registry.add({
      sessionId: (this.deps.newSessionId ?? defaultSessionId)(),
      projectId: caller.projectId,
      terminalId: info.id,
      transport: profile.id,
      drivability: profile.drivability,
      title: launch.title,
      subtitle: launch.subtitle,
      ownerSessionId: info.ownerSessionId,
      requestKey,
      createdAt: info.startedAt,
      cursor: 0,
    });
    return this.view(session);
  }

  async list(caller: TerminalUseCaller): Promise<ListItem[]> {
    const items: ListItem[] = [];
    for (const session of this.registry.all(caller.projectId)) {
      try {
        const view = await this.view(session);
        items.push({
          sessionId: view.sessionId,
          terminalId: view.terminalId,
          ownerSessionId: view.ownerSessionId,
          title: view.title,
          transport: view.transport,
          state: view.state,
          leaseOwner: view.leaseOwner,
          idleMs: view.idleMs,
        });
      } catch (error) {
        if (toTerminalUseError(error).code !== "SESSION_NOT_FOUND") throw error;
        this.drop(session.sessionId);
      }
    }
    return items;
  }

  async info(caller: TerminalUseCaller, sessionId: string): Promise<TerminalSessionView> {
    return this.view(this.session(caller, sessionId));
  }

  




  async ownedBy(projectId: string, ownerSessionId: string): Promise<TerminalSessionView[]> {
    const views: TerminalSessionView[] = [];
    for (const session of this.registry.all(projectId)) {
      if (session.ownerSessionId !== ownerSessionId) continue;
      try {
        views.push(await this.view(session));
      } catch (error) {
        if (toTerminalUseError(error).code !== "SESSION_NOT_FOUND") throw error;
        this.drop(session.sessionId);
      }
    }
    return views;
  }

  
  async read(caller: TerminalUseCaller, sessionId: string, options: ReadOptions = {}): Promise<ReadResult> {
    const session = this.session(caller, sessionId);
    const info = this.infoOf(session.terminalId);
    const limit = integer(options.limit ?? DEFAULT_READ_LINES, "limit", 1, MAX_READ_LINES);
    const after = integer(options.cursor ?? session.cursor, "cursor", 0, Number.MAX_SAFE_INTEGER);
    const result = this.deps.manager.read(session.terminalId, after, { lines: limit, bytes: 16 * 1024 });
    this.registry.setCursor(sessionId, result.cursor);
    const probe = await this.deps.manager.waitFor(session.terminalId, { exit: true }, 0);
    return {
      
      lines: result.lines.map((line) => this.redactText(sessionId, line)),
      cursor: result.cursor,
      state: deriveSessionState({ recordState: info.state, sequence: probe.cursor, idleMs: probe.idleMs }),
      idleMs: probe.idleMs,
      truncated: result.truncated,
      ...(result.reset ? { reset: true } : {}),
    };
  }

  




  async write(caller: TerminalUseCaller, sessionId: string, input: WriteInput): Promise<WriteResult> {
    const session = this.session(caller, sessionId);
    if (typeof input.data !== "string" || !input.data.length) throw invalidInput("data is required.");
    if (input.data.includes("\0")) throw invalidInput("data must not contain NUL.");
    if (Buffer.byteLength(input.data, "utf8") > MAX_WRITE_BYTES)
      throw invalidInput(`data exceeds ${MAX_WRITE_BYTES} bytes.`);
    const requestId = input.requestId ?? randomUUID();
    if (!REQUEST_ID.test(requestId)) throw invalidInput("requestId must match /^[\\w:-]{8,128}$/.");
    await this.writable(session);
    const data = await this.substitute(session, input.data, input.secretSlot, input.signal);
    if (data !== input.data && data.includes("\0")) throw invalidInput("A referenced credential contains NUL.");
    try {
      this.deps.manager.write(session.terminalId, data, requestId, false, "agent");
    } catch (error) {
      const mapped = toTerminalUseError(error);
      if (mapped.code === "LEASE_HELD_BY_HUMAN") return { ok: false, denied: { reason: "lease-held-by-human" } };
      throw mapped;
    }
    return { ok: true, cursor: this.deps.manager.snapshot(session.terminalId).sequence };
  }

  async run(caller: TerminalUseCaller, sessionId: string, input: RunInput): Promise<RunResult> {
    const session = this.session(caller, sessionId);
    if (typeof input.command !== "string" || !input.command.trim()) throw invalidInput("command is required.");
    if (input.command.includes("\0")) throw invalidInput("command must not contain NUL.");
    if (input.command.length > MAX_COMMAND_CHARS)
      throw invalidInput(`command exceeds ${MAX_COMMAND_CHARS} characters.`);
    const options: RunOptions = {
      timeoutMs:
        input.timeoutMs === undefined
          ? undefined
          : integer(input.timeoutMs, "timeoutMs", RUN_TIMEOUT_LIMITS.min, RUN_TIMEOUT_LIMITS.max),
      expect: validateExpectation(input.expect),
      requestId: randomUUID(),
    };
    const view = await this.writable(session);
    const controller = new AbortController();
    this.track(session.terminalId, controller);
    try {
      const command = await this.substitute(session, input.command, input.secretSlot, combine(input.signal, controller.signal));
      if (command !== input.command && command.includes("\0")) throw invalidInput("A referenced credential contains NUL.");
      const result = await runCommand(
        this.deps.manager,
        { terminalId: session.terminalId, sentinel: view.capabilities.sentinel },
        command,
        { ...options, signal: combine(input.signal, controller.signal) },
      );
      
      this.registry.recordCommand(sessionId, {
        command: input.command,
        exitCode: result.exitCode,
        durationMs: result.durationMs,
      });
      this.registry.setCursor(sessionId, result.cursor);
      return { ...result, output: this.redactText(session.sessionId, result.output) };
    } catch (error) {
      throw toTerminalUseError(error);
    } finally {
      this.untrack(session.terminalId, controller);
    }
  }

  
  async wait(caller: TerminalUseCaller, sessionId: string, input: WaitInput): Promise<WaitResult> {
    const session = this.session(caller, sessionId);
    const info = this.infoOf(session.terminalId);
    const until = validateUntil(input.until);
    const timeoutMs =
      input.timeoutMs === undefined
        ? DEFAULT_WAIT_TIMEOUT_MS
        : integer(input.timeoutMs, "timeoutMs", 0, WAIT_TIMEOUT_MAX_MS);
    const waited = await abortable(this.deps.manager.waitFor(session.terminalId, until, timeoutMs), input.signal);
    if (waited !== ABORTED) {
      if (waited.output !== undefined) {
        const capped = capOutput(waited.output);
        return { ...waited, output: this.redactText(session.sessionId, capped.output) };
      }
      return waited;
    }
    const probe = await this.deps.manager.waitFor(session.terminalId, { exit: true }, 0);
    return {
      matched: false,
      state: deriveSessionState({ recordState: info.state, sequence: probe.cursor, idleMs: probe.idleMs }),
      idleMs: probe.idleMs,
      cursor: this.deps.manager.snapshot(session.terminalId).sequence,
    };
  }

  async resize(caller: TerminalUseCaller, sessionId: string, cols: number, rows: number): Promise<{ ok: true }> {
    const session = this.session(caller, sessionId);
    integer(cols, "cols", 2, 500);
    integer(rows, "rows", 1, 300);
    await this.writable(session);
    this.deps.manager.resize(session.terminalId, cols, rows);
    return { ok: true };
  }

  
  async interrupt(caller: TerminalUseCaller, sessionId: string): Promise<{ ok: true }> {
    const session = this.session(caller, sessionId);
    await this.writable(session);
    try {
      this.deps.manager.write(session.terminalId, "\x03", randomUUID(), false, "agent");
    } catch (error) {
      throw toTerminalUseError(error);
    }
    for (const controller of this.inflight.get(session.terminalId) ?? []) controller.abort();
    return { ok: true };
  }

  




  async close(caller: TerminalUseCaller, sessionId: string): Promise<{ closed: true }> {
    const session = this.session(caller, sessionId);
    this.registry.remove(session.sessionId);
    for (const controller of this.inflight.get(session.terminalId) ?? []) controller.abort();
    try {
      await this.deps.manager.stop(session.terminalId);
    } catch (error) {
      throw toTerminalUseError(error);
    } finally {
      this.forgetSecrets(session.sessionId);
    }
    await this.deps.manager.remove(session.terminalId).catch(() => {});
    return { closed: true };
  }

  
  lease(caller: TerminalUseCaller, sessionId: string, action: LeaseAction): { ok: true; leaseOwner: LeaseOwner } {
    const session = this.session(caller, sessionId);
    this.infoOf(session.terminalId);
    if (action === "take") this.deps.manager.setLeaseOwner(session.terminalId, "human");
    else if (action === "release") this.deps.manager.setLeaseOwner(session.terminalId, "agent");
    else throw invalidInput('action must be "take" or "release".');
    return { ok: true, leaseOwner: leaseOwnerOf(this.deps.manager.leaseOf(session.terminalId)) };
  }

  




  secret(caller: TerminalUseCaller, sessionId: string, input: SecretInput): SecretBindResult {
    const session = this.session(caller, sessionId);
    if (!input || typeof input !== "object" || !SECRET_KINDS.includes(input.kind))
      throw invalidInput(`kind must be one of ${SECRET_KINDS.join(", ")}.`);
    if (input.label !== undefined && (typeof input.label !== "string" || input.label.length > MAX_SECRET_LABEL_CHARS))
      throw invalidInput(`label must be a string of at most ${MAX_SECRET_LABEL_CHARS} characters.`);
    const label = input.label?.trim() || `${session.title} ${input.kind}`.slice(0, MAX_SECRET_LABEL_CHARS);
    try {
      const slot = this.vault.create({ sessionId: session.sessionId, label, target: session.title });
      const form = this.securityAsk.createForm({ sessionId: session.sessionId, slotId: slot.slotId, label, kind: input.kind });
      const forms = this.pendingForms.get(session.sessionId) ?? [];
      forms.push({ slotId: slot.slotId, label, form });
      this.pendingForms.set(session.sessionId, forms);
      this.secretTerminals.set(session.terminalId, session.sessionId);
      return { slotId: slot.slotId, masked: SECRET_MASK, label: slot.label, expiresAt: slot.expiresAt, form };
    } catch (error) {
      throw toTerminalUseError(error);
    }
  }

  




  answer(caller: TerminalUseCaller, sessionId: string, input: SecretAnswerInput): SecretSlotHandle {
    const session = this.session(caller, sessionId);
    const raw = (input ?? {}) as unknown as Record<string, unknown>;
    try {
      
      const handle = this.securityAsk.sealAndAnswer({
        ...(raw.answers !== undefined ? { answers: raw.answers as never } : {}),
        formId: raw.formId as string,
        sessionId: session.sessionId,
        ivB64: raw.ivB64 as string,
        ctB64: raw.ctB64 as string,
        clientPublicKeyB64: raw.clientPublicKeyB64 as string,
      });
      this.dropPendingForm(session.sessionId, raw.formId);
      return { slotId: handle.slotId, masked: SECRET_MASK, label: handle.label, expiresAt: handle.expiresAt };
    } catch (error) {
      const mapped = toTerminalUseError(error);
      if (mapped.code === "SECRET_FORM_EXPIRED" || mapped.code === "SECRET_EXPIRED") this.dropPendingForm(session.sessionId, raw.formId);
      throw mapped;
    }
  }

  private dropPendingForm(sessionId: string, formId: unknown): void {
    const forms = this.pendingForms.get(sessionId);
    if (!forms) return;
    const rest = forms.filter((entry) => entry.form.formId !== formId);
    if (rest.length) this.pendingForms.set(sessionId, rest);
    else this.pendingForms.delete(sessionId);
  }
}

function defaultSessionId(): string {
  return `tu_${randomBytes(8).toString("hex")}`;
}

function combine(a: AbortSignal | undefined, b: AbortSignal): AbortSignal {
  return a ? AbortSignal.any([a, b]) : b;
}

function validateExpectation(expect: RunInput["expect"]): RunOptions["expect"] {
  if (expect === undefined) return undefined;
  if (!expect || typeof expect !== "object") throw invalidInput("expect must be an object with pattern or idleMs.");
  const { pattern, idleMs } = expect;
  if (pattern !== undefined && (typeof pattern !== "string" || !pattern.length || pattern.length > 500))
    throw invalidInput("expect.pattern must be a 1–500 character regex.");
  if (idleMs !== undefined) integer(idleMs, "expect.idleMs", 0, WAIT_TIMEOUT_MAX_MS);
  if (pattern === undefined && idleMs === undefined) throw invalidInput("expect needs pattern or idleMs.");
  try {
    if (pattern !== undefined) new RegExp(pattern);
  } catch (error) {
    throw invalidInput(error instanceof Error ? error.message : "expect.pattern is not a valid regex.");
  }
  return { ...(pattern !== undefined ? { pattern } : {}), ...(idleMs !== undefined ? { idleMs } : {}) };
}

function validateUntil(until: WaitUntil): WaitUntil {
  if (!until || typeof until !== "object") throw invalidInput("until must be exactly one of idleMs, pattern or exit.");
  const keys = Object.keys(until);
  if (keys.length !== 1) throw invalidInput("until must be exactly one of idleMs, pattern or exit.");
  if ("exit" in until) {
    if (until.exit !== true) throw invalidInput("until.exit must be true.");
    return { exit: true };
  }
  if ("pattern" in until) {
    const pattern = (until as { pattern: unknown }).pattern;
    if (typeof pattern !== "string" || !pattern.length || pattern.length > 500)
      throw invalidInput("until.pattern must be a 1–500 character regex.");
    try {
      new RegExp(pattern);
    } catch (error) {
      throw invalidInput(error instanceof Error ? error.message : "until.pattern is not a valid regex.");
    }
    return { pattern };
  }
  const idleMs = (until as { idleMs?: unknown }).idleMs;
  integer(idleMs, "until.idleMs", 0, WAIT_TIMEOUT_MAX_MS);
  return { idleMs: idleMs as number };
}
