













import { toModelToolName } from "../local-node/modules/agent-runtime/loop-ai-tools.js";
import {
  ToolHostError,
  isToolHostErrorCode,
  type SessionToolAdmission,
  type SessionToolHandle,
  type SessionToolProvider,
  type ToolCall,
  type ToolHostSessionDescription,
  type ToolHostWireError,
  type ToolManifestEntry,
  type ToolMutability,
  type ToolProvider,
  type ToolProviderContext,
  type ToolProviderOutput,
  type ToolProviderSource,
  type ToolSessionScope,
} from "./protocol.js";
import { MCP_CONTROL_TOOL_IDS } from "./providers/mcp/mcp-names.js";


interface CatalogSession {
  
  allowedTools: string[];
}

interface CatalogEntry {
  entry: ToolManifestEntry;
  
  provider?: ToolProvider;
}


interface DynamicEntry {
  provider: ToolProvider;
  nativeName: string;
  entry: ToolManifestEntry;
}


interface ProviderSession {
  handles: number;
}

const MUTABILITIES: ReadonlySet<string> = new Set<ToolMutability>([
  "read",
  "write",
  "task",
]);

function requireName(value: unknown, label: string): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new Error(`${label} must be a non-empty string`);
  }
  if (value.length > 256) {
    throw new Error(`${label} must be at most 256 characters`);
  }
  return value;
}

function isStreamingProvider(
  provider: ToolProviderSource,
): provider is ToolProvider {
  const candidate = provider as ToolProvider;
  return (
    typeof candidate.tools === "function" &&
    typeof candidate.execute === "function"
  );
}


function normalizeEntry(
  entry: ToolManifestEntry,
  providerName: string,
): ToolManifestEntry {
  if (typeof entry !== "object" || entry === null || Array.isArray(entry)) {
    throw new Error(`provider ${providerName} declared a non-object tool entry`);
  }
  const name = requireName(entry.name, `provider ${providerName} tool name`);
  if (typeof entry.description !== "string") {
    throw new Error(`tool ${name} must declare a string description`);
  }
  const schema = entry.inputSchema;
  if (typeof schema !== "object" || schema === null || Array.isArray(schema)) {
    throw new Error(`tool ${name} must declare an object inputSchema`);
  }
  if (!MUTABILITIES.has(entry.mutability)) {
    throw new Error(`tool ${name} must declare mutability read, write or task`);
  }
  if (entry.category !== undefined && typeof entry.category !== "string") {
    throw new Error(`tool ${name} category must be a string when present`);
  }
  if (entry.route !== undefined && entry.route !== "rpc") {
    throw new Error(`tool ${name} cannot declare route ${String(entry.route)}`);
  }
  return Object.freeze({
    name,
    description: entry.description,
    inputSchema: Object.freeze({ ...schema }),
    route: "rpc" as const,
    ...(entry.category !== undefined ? { category: entry.category } : {}),
    mutability: entry.mutability,
  });
}


const HASHED_ALIAS = /^synax__(.+)_([0-9a-f]{16})$/;


const ENGINE_CONTROL_NAMES: ReadonlySet<string> = new Set(
  [...MCP_CONTROL_TOOL_IDS].flatMap((id) => [id, toModelToolName(id, true)]),
);


function nativeCandidates(alias: string): string[] {
  const hashed = HASHED_ALIAS.exec(alias);
  const base = hashed ? hashed[1] : alias;
  const candidates = new Set<string>([base]);
  const all = base.replace(/_/g, ".");
  if (all !== base) candidates.add(all);
  for (let index = 0; index < base.length; index += 1) {
    if (base[index] !== "_") continue;
    candidates.add(`${base.slice(0, index)}.${base.slice(index + 1)}`);
  }
  candidates.delete(alias);
  const restored = [...candidates];
  return hashed
    ? restored
    : restored.filter((candidate) => toModelToolName(candidate, true) === alias);
}










export class ToolCatalog implements SessionToolAdmission {
  private readonly entries = new Map<string, CatalogEntry>();
  
  private readonly aliases = new Map<string, string>();
  private readonly legacy = new Map<string, SessionToolProvider>();
  private readonly streaming: ToolProvider[] = [];
  private readonly sessions = new Map<string, CatalogSession>();
  
  private readonly scopes = new Map<string, ToolSessionScope>();
  

  private readonly providerSessions = new Map<
    ToolProvider,
    Map<string, ProviderSession>
  >();

  constructor(providers: readonly ToolProviderSource[]) {
    for (const provider of providers) {
      if (isStreamingProvider(provider)) {
        this.addStreaming(provider);
      } else {
        this.addLegacy(provider);
      }
    }
    this.claimAliases();
  }

  
  get tools(): string[] {
    return [...this.entries.keys()].sort();
  }

  




  sessionProviders(): SessionToolProvider[] {
    const adapted: SessionToolProvider[] = [];
    for (const [name, registered] of this.entries) {
      if (!registered.provider) continue;
      adapted.push(
        adaptTool(this, name, registered.provider, registered.entry, name),
      );
    }
    for (const [alias, nativeName] of this.aliases) {
      const registered = this.entries.get(nativeName);
      if (!registered?.provider) continue;
      adapted.push(
        adaptTool(
          this,
          alias,
          registered.provider,
          registered.entry,
          nativeName,
        ),
      );
    }
    return [...adapted, ...this.legacy.values()];
  }

  
  rememberSession(description: ToolHostSessionDescription): void {
    this.sessions.set(description.sessionId, {
      allowedTools: [...description.allowedTools],
    });
  }

  
  forgetSession(sessionId: string): void {
    this.sessions.delete(sessionId);
    this.scopes.delete(sessionId);
  }

  





  manifest(sessionId: string): ToolManifestEntry[] {
    const session = this.sessions.get(sessionId);
    if (!session) {
      throw new ToolHostError(
        404,
        "SESSION_NOT_FOUND",
        `session is not ensured: ${sessionId}`,
      );
    }
    const tools: ToolManifestEntry[] = [];
    for (const name of session.allowedTools) {
      const dynamic = this.resolveDynamic(sessionId, name);
      if (dynamic) {
        tools.push(dynamic.entry);
        continue;
      }
      const registered = this.staticEntry(name);
      if (registered) tools.push(this.advertisedEntry(name, registered));
    }
    return tools;
  }

  




  async retainProviderSession(
    provider: ToolProvider,
    scope: ToolSessionScope,
  ): Promise<void> {
    this.scopes.set(scope.sessionId, scope);
    let sessions = this.providerSessions.get(provider);
    let entry = sessions?.get(scope.sessionId);
    if (!entry) {
      await provider.openSession?.(scope);
      if (!sessions) {
        sessions = new Map();
        this.providerSessions.set(provider, sessions);
      }
      entry = { handles: 0 };
      sessions.set(scope.sessionId, entry);
    }
    entry.handles += 1;
  }

  




  async releaseProviderSession(
    provider: ToolProvider,
    sessionId: string,
  ): Promise<void> {
    const sessions = this.providerSessions.get(provider);
    const entry = sessions?.get(sessionId);
    if (!sessions || !entry) return;
    entry.handles -= 1;
    if (entry.handles > 0) return;
    sessions.delete(sessionId);
    if (sessions.size === 0) this.providerSessions.delete(provider);
    await provider.closeSession?.(sessionId);
  }

  







  async openSession(
    scope: ToolSessionScope,
    admittedTools: readonly string[],
  ): Promise<void> {
    for (const provider of this.streaming) {
      const relevant = admittedTools.some(
        (name) =>
          !this.entries.has(name) &&
          !this.aliases.has(name) &&
          this.providerClaimsName(provider, name),
      );
      const staticRelevant = admittedTools.some(
        (name) => this.staticEntry(name)?.provider === provider,
      );
      if (!relevant && !staticRelevant) continue;
      await this.openProviderSession(provider, scope, admittedTools);
    }
  }

  




  async reconcileSession(
    scope: ToolSessionScope,
    admittedTools: readonly string[],
  ): Promise<void> {
    this.scopes.set(scope.sessionId, scope);
    for (const provider of this.streaming) {
      if (!provider.reconcileSession) continue;
      const relevant = admittedTools.some(
        (name) =>
          !this.entries.has(name) &&
          !this.aliases.has(name) &&
          this.providerClaimsName(provider, name),
      );
      const staticRelevant = admittedTools.some(
        (name) => this.staticEntry(name)?.provider === provider,
      );
      if (!relevant && !staticRelevant) continue;
      if (!this.providerSessions.get(provider)?.has(scope.sessionId)) {
        await this.openProviderSession(provider, scope, admittedTools);
        continue;
      }
      await provider.reconcileSession(scope, admittedTools);
    }
  }

  
  claims(name: string): boolean {
    if (this.staticEntry(name)) return true;
    return this.streaming.some((provider) =>
      this.providerClaimsName(provider, name),
    );
  }

  






  reachableTools(
    sessionId: string,
    admittedTools: readonly string[],
  ): readonly ToolManifestEntry[] {
    const reachable: ToolManifestEntry[] = [];
    for (const name of admittedTools) {
      const dynamic = this.resolveDynamic(sessionId, name);
      if (dynamic) {
        reachable.push(dynamic.entry);
        continue;
      }
      const registered = this.staticEntry(name);
      if (registered) reachable.push(this.advertisedEntry(name, registered));
    }
    return reachable;
  }

  
  async createHandle(
    sessionId: string,
    entry: ToolManifestEntry,
  ): Promise<SessionToolHandle> {
    const scope = this.scopes.get(sessionId);
    if (!scope) {
      throw new ToolHostError(
        404,
        "SESSION_NOT_FOUND",
        `session is not ensured: ${sessionId}`,
      );
    }
    const dynamic = this.resolveDynamic(sessionId, entry.name);
    if (!dynamic) {
      throw new ToolHostError(
        400,
        "TOOL_NOT_FOUND",
        `no provider claims ${entry.name}`,
      );
    }
    return adaptTool(
      this,
      entry.name,
      dynamic.provider,
      dynamic.entry,
      dynamic.nativeName,
    ).createSessionTool(scope);
  }

  
  async closeSession(sessionId: string): Promise<void> {
    this.scopes.delete(sessionId);
    const closes: Promise<void>[] = [];
    for (const [provider, sessions] of [...this.providerSessions]) {
      if (!sessions.has(sessionId)) continue;
      sessions.delete(sessionId);
      if (sessions.size === 0) this.providerSessions.delete(provider);
      closes.push(
        Promise.resolve(provider.closeSession?.(sessionId)).catch(() => undefined),
      );
    }
    await Promise.all(closes);
  }

  






  private async openProviderSession(
    provider: ToolProvider,
    scope: ToolSessionScope,
    admittedTools?: readonly string[],
  ): Promise<void> {
    this.scopes.set(scope.sessionId, scope);
    let sessions = this.providerSessions.get(provider);
    if (sessions?.has(scope.sessionId)) return;
    await provider.openSession?.(scope, admittedTools);
    if (!sessions) {
      sessions = new Map();
      this.providerSessions.set(provider, sessions);
    }
    if (!sessions.has(scope.sessionId)) {
      sessions.set(scope.sessionId, { handles: 0 });
    }
  }

  private claimsFor(provider: ToolProvider, name: string): boolean {
    return provider.canServe?.(name) === true;
  }

  
  private providerClaimsName(provider: ToolProvider, name: string): boolean {
    if (ENGINE_CONTROL_NAMES.has(name)) return false;
    if (this.claimsFor(provider, name)) return true;
    if (typeof provider.canServe !== "function") return false;
    return nativeCandidates(name).some(
      (candidate) =>
        !ENGINE_CONTROL_NAMES.has(candidate) &&
        this.claimsFor(provider, candidate),
    );
  }

  
  private staticEntry(name: string): CatalogEntry | undefined {
    const direct = this.entries.get(name);
    if (direct) return direct;
    const nativeName = this.aliases.get(name);
    return nativeName === undefined ? undefined : this.entries.get(nativeName);
  }

  
  private advertisedEntry(
    name: string,
    registered: CatalogEntry,
  ): ToolManifestEntry {
    return registered.entry.name === name
      ? { ...registered.entry }
      : { ...registered.entry, name };
  }

  
  private resolveDynamic(
    sessionId: string,
    name: string,
  ): DynamicEntry | undefined {
    for (const provider of this.streaming) {
      if (!provider.sessionTools) continue;
      const tools = provider.sessionTools(sessionId);
      const candidate =
        tools.find((entry) => entry.name === name) ??
        tools.find((entry) => toModelToolName(entry.name, true) === name);
      if (!candidate || !this.claimsFor(provider, candidate.name)) continue;
      const normalized = normalizeEntry(candidate, provider.name);
      return {
        provider,
        nativeName: normalized.name,
        entry:
          normalized.name === name
            ? normalized
            : Object.freeze({ ...normalized, name }),
      };
    }
    return undefined;
  }

  
  private claimAliases(): void {
    for (const [name, registered] of [...this.entries]) {
      if (!registered.provider) continue;
      const alias = toModelToolName(name, true);
      if (alias === name) continue;
      if (this.entries.has(alias) || this.aliases.has(alias)) continue;
      this.aliases.set(alias, name);
    }
  }

  private addStreaming(provider: ToolProvider): void {
    requireName(provider.name, "tool provider name");
    this.streaming.push(provider);
    const entries = provider.tools();
    if (!Array.isArray(entries)) {
      throw new Error(`tool provider ${provider.name} did not return an array`);
    }
    if (entries.length === 0 && typeof provider.canServe !== "function") {
      
      throw new Error(`tool provider ${provider.name} exposes no tools`);
    }
    for (const entry of entries) {
      const normalized = normalizeEntry(entry, provider.name);
      this.claim(normalized.name, {
        entry: normalized,
        provider,
      });
    }
  }

  private addLegacy(provider: SessionToolProvider): void {
    const name = requireName(provider.name, "tool provider name");
    if (typeof provider.createSessionTool !== "function") {
      throw new Error(
        `tool provider ${name} implements neither ToolProvider nor SessionToolProvider`,
      );
    }
    this.claim(name, {
      entry: Object.freeze({
        name,
        description:
          typeof provider.description === "string" ? provider.description : "",
        inputSchema:
          typeof provider.inputSchema === "object" &&
          provider.inputSchema !== null
            ? Object.freeze({ ...provider.inputSchema })
            : Object.freeze({ type: "object" }),
        route: "rpc" as const,
        
        mutability: "write" as const,
      }),
    });
    this.legacy.set(name, provider);
  }

  private claim(name: string, entry: CatalogEntry): void {
    if (this.entries.has(name)) {
      throw new Error(`duplicate tool name: ${name}`);
    }
    this.entries.set(name, entry);
  }
}


function adaptTool(
  catalog: ToolCatalog,
  admittedName: string,
  provider: ToolProvider,
  entry: ToolManifestEntry,
  nativeName: string,
): SessionToolProvider {
  return {
    name: admittedName,
    description: entry.description,
    inputSchema: entry.inputSchema,
    async createSessionTool(scope): Promise<SessionToolHandle> {
      await catalog.retainProviderSession(provider, scope);
      return {
        execute(input, context): Promise<ToolProviderOutput> {
          return drainToolCall(provider, nativeName, input, context);
        },
        async dispose(): Promise<void> {
          await catalog.releaseProviderSession(provider, scope.sessionId);
        },
      };
    },
  };
}










async function drainToolCall(
  provider: ToolProvider,
  nativeName: string,
  input: unknown,
  context: ToolProviderContext,
): Promise<ToolProviderOutput> {
  const call: ToolCall = {
    requestId: context.requestId,
    sessionId: context.sessionId,
    runId: context.runId,
    callId: context.callId,
    tool: nativeName,
    input,
    metadata: context.metadata,
    ...(context.idleTimeoutMs !== undefined
      ? { idleTimeoutMs: context.idleTimeoutMs }
      : {}),
  };
  const iterator = provider.execute(call, context)[Symbol.asyncIterator]();
  let terminal: ToolProviderOutput | undefined;
  let exhausted = false;
  try {
    while (terminal === undefined && !exhausted) {
      if (context.signal.aborted) break;
      const next = await iterator.next();
      if (next.done) {
        exhausted = true;
        break;
      }
      const event = next.value;
      if (event.type === "progress") {
        context.emitProgress(event.progress);
      } else if (event.type === "heartbeat") {
        
        context.heartbeat?.();
      } else if (event.type === "result") {
        terminal = {
          result: event.result,
          isError: event.isError === true,
          ...(event.deliveryEffect && { deliveryEffect: event.deliveryEffect }),
        };
      } else {
        throw wireError(event.error);
      }
    }
  } finally {
    if (!exhausted && typeof iterator.return === "function") {
      await iterator.return().catch(() => undefined);
    }
  }
  if (terminal !== undefined) return terminal;
  if (context.signal.aborted) throw abortReason(context.signal);
  throw new ToolHostError(
    502,
    "TOOL_FAILED",
    `provider ${provider.name} finished ${nativeName} without a result or error event`,
  );
}

function wireError(error: ToolHostWireError): ToolHostError {
  return new ToolHostError(
    500,
    isToolHostErrorCode(error.code) ? error.code : "TOOL_FAILED",
    typeof error.message === "string" ? error.message : "tool provider failed",
    error.details,
  );
}

function abortReason(signal: AbortSignal): unknown {
  return (
    signal.reason ??
    new ToolHostError(499, "REQUEST_ABORTED", "tool call was aborted")
  );
}
