import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import type { FlowChannel, FlowChannelKind, FlowMember } from "../../../../../packages/contracts/flow.js";
import { RuntimeSidecarClient } from "../../agent-runtime/sidecar/sidecar-client.js";
import { FlowLedgerError, type FlowAppendDraft, type FlowLedger } from "../flow-ports.js";
import { MemoryFlowLedger } from "../memory-ledger.js";
import { SidecarFlowLedger } from "../sidecar-ledger.js";
import { createFlowLedger, FLOW_LEDGER_MODE_ENV } from "../ledger-factory.js";
import { RustRuntimeSupervisor, resolveRustRuntimeSidecarBinary } from "../../../infrastructure/runtime/rust-sidecar.js";

function channelId(): string {
  return `ch_${randomUUID()}`;
}


function channelInput(id: string, settings?: FlowChannel["settings"], kind: string = "group") {
  return { id, projectId: "p_kernel", kind: kind as FlowChannelKind, name: `容器 ${id.slice(-4)}`, memberCap: 3, ...(settings ? { settings } : {}) };
}

function member(agentId: string): FlowMember {
  return { agentId, name: `成员 ${agentId}`, role: "前端", hue: 210, joinedSeq: 1 };
}

function peerDraft(from: string, to: string, hop: number, key: string): FlowAppendDraft {
  return {
    type: "message.posted",
    actor: { kind: "agent", agentId: from },
    payload: {
      messageId: key,
      text: `peer ${key}`,
      hop,
      correlationId: key,
      peer: { kind: "inform", correlationId: key, to },
    },
    idempotencyKey: key,
  };
}





function handoffDraft(cardId: string, from: string, to: string): FlowAppendDraft {
  return {
    type: "card.posted",
    actor: { kind: "system" },
    payload: {
      card: {
        cardId,
        kind: "handoff",
        revision: 1,
        state: "open",
        data: {
          title: "交接",
          from,
          to,
          reason: "换人接手",
          summary: "交接进行中",
          state: "offered",
          auto: false,
          handoffId: cardId,
        },
      },
    },
    idempotencyKey: cardId,
  };
}

async function expectLedgerError(run: Promise<unknown>, code: FlowLedgerError["code"], snippet?: string): Promise<void> {
  const outcome = await run.then(() => undefined, (error: unknown) => error);
  expect(outcome, `expected ${code}, resolved instead`).toBeInstanceOf(FlowLedgerError);
  expect((outcome as FlowLedgerError).code).toBe(code);
  if (snippet) expect((outcome as FlowLedgerError).message).toContain(snippet);
}

async function cases(ledger: FlowLedger): Promise<void> {
  
  const container = channelId();
  const created = await ledger.createChannel({ channel: channelInput(container, { hop: 4, budget: 1 }, "container"), members: [member("ag_a"), member("ag_b")] });
  expect(created.kind).toBe("container");
  expect((await ledger.getChannel(container)).kind).toBe("container");
  await ledger.append(container, [peerDraft("ag_a", "ag_b", 1, "peer:c1")]);
  await expectLedgerError(ledger.append(container, [peerDraft("ag_a", "ag_missing", 1, "peer:cm")]), "VALIDATION", "ag_missing");
  await expectLedgerError(ledger.append(container, [peerDraft("ag_a", "ag_b", 5, "peer:co")]), "VALIDATION", "hop");
  await expectLedgerError(ledger.append(container, [peerDraft("ag_a", "ag_b", 1, "peer:c2")]), "VALIDATION", "budget");
  const storedGroup = channelId();
  expect((await ledger.createChannel({ channel: channelInput(storedGroup), members: [member("ag_a")] })).kind).toBe("group");
  expect((await ledger.getChannel(storedGroup)).kind).toBe("group");
  await expectLedgerError(ledger.createChannel({ channel: channelInput(channelId(), undefined, "room"), members: [] }), "VALIDATION", "kind");

  const id = channelId();
  await ledger.createChannel({ channel: channelInput(id, { hop: 4, budget: 6 }), members: [member("ag_a"), member("ag_b")] });
  const ok = await ledger.append(id, [peerDraft("ag_a", "ag_b", 1, "peer:ok")]);
  expect(ok.duplicates).toEqual([false]);
  const replay = await ledger.append(id, [peerDraft("ag_a", "ag_b", 1, "peer:ok")]);
  expect(replay.duplicates).toEqual([true]);
  await expectLedgerError(ledger.append(id, [peerDraft("ag_a", "ag_missing", 1, "peer:missing")]), "VALIDATION", "ag_missing");
  await expectLedgerError(ledger.append(id, [peerDraft("ag_a", "ag_b", 5, "peer:over")]), "VALIDATION", "hop");

  const tight = channelId();
  await ledger.createChannel({ channel: channelInput(tight, { hop: 4, budget: 1 }), members: [member("ag_a"), member("ag_b")] });
  await ledger.append(tight, [peerDraft("ag_a", "ag_b", 1, "peer:b1")]);
  await expectLedgerError(ledger.append(tight, [peerDraft("ag_a", "ag_b", 1, "peer:b2")]), "VALIDATION", "budget");

  const handoff = channelId();
  await ledger.createChannel({ channel: channelInput(handoff), members: [member("ag_a"), member("ag_b")] });
  const card = await ledger.append(handoff, [handoffDraft("handoff:h1", "ag_a", "ag_b")]);
  expect(card.duplicates).toEqual([false]);
  await expectLedgerError(ledger.append(handoff, [handoffDraft("handoff:h2", "ag_a", "ag_missing")]), "VALIDATION", "ag_missing");
}

describe("MemoryFlowLedger kernel writes", () => {
  it("enforces peer, hop, budget and handoff membership", async () => {
    await cases(new MemoryFlowLedger());
  });
});

let sidecar: { ledger: FlowLedger; close: () => Promise<void> } | undefined;
let sidecarSkip = "";

async function boot(): Promise<void> {
  let binary: string;
  try {
    binary = resolveRustRuntimeSidecarBinary();
  } catch (error) {
    sidecarSkip = error instanceof Error ? error.message : String(error);
    return;
  }
  const dataRoot = await fs.mkdtemp(path.join(os.tmpdir(), "synax-flow-kernel-"));
  const supervisor = new RustRuntimeSupervisor({ dataRoot, binaryPath: binary, startTimeoutMs: 30_000 });
  try {
    await supervisor.start();
  } catch (error) {
    sidecarSkip = error instanceof Error ? error.message : String(error);
    await fs.rm(dataRoot, { recursive: true, force: true }).catch(() => {});
    return;
  }
  const client = new RuntimeSidecarClient({ socketPath: supervisor.socketPath, token: supervisor.token });
  try {
    const ready = await client.connect();
    if (!ready.capabilities.includes("flow")) {
      sidecarSkip = "sidecar lacks flow capability";
      client.close();
      await supervisor.stop();
      await fs.rm(dataRoot, { recursive: true, force: true }).catch(() => {});
      return;
    }
  } catch (error) {
    sidecarSkip = error instanceof Error ? error.message : String(error);
    client.close();
    await supervisor.stop();
    await fs.rm(dataRoot, { recursive: true, force: true }).catch(() => {});
    return;
  }
  sidecar = {
    ledger: new SidecarFlowLedger({ client }),
    close: async () => {
      client.close();
      await supervisor.stop();
      await fs.rm(dataRoot, { recursive: true, force: true }).catch(() => {});
    },
  };
}

await boot();
afterAll(async () => {
  await sidecar?.close();
});

describe("sidecar command kernel writes", () => {
  
  const required = process.env[FLOW_LEDGER_MODE_ENV] === "sidecar";
  const run = sidecar || required ? it : it.skip;
  run(`matches MemoryFlowLedger${sidecar ? "" : ` (skipped: ${sidecarSkip})`}`, async () => {
    if (!sidecar) throw new Error(`SYNAX_FLOW_LEDGER=sidecar but no sidecar: ${sidecarSkip}`);
    expect(sidecar.ledger).toBeInstanceOf(SidecarFlowLedger);
    expect(sidecar.ledger).not.toBeInstanceOf(MemoryFlowLedger);
    await cases(sidecar.ledger);
  });
});

describe("SYNAX_FLOW_LEDGER=sidecar", () => {
  it("refuses to fall back to a memory ledger when no sidecar address is configured", async () => {
    const saved = { mode: process.env[FLOW_LEDGER_MODE_ENV], socket: process.env.SYNAX_RUNTIME_SIDECAR_SOCKET, token: process.env.SYNAX_RUNTIME_SIDECAR_TOKEN };
    process.env[FLOW_LEDGER_MODE_ENV] = "sidecar";
    delete process.env.SYNAX_RUNTIME_SIDECAR_SOCKET;
    delete process.env.SYNAX_RUNTIME_SIDECAR_TOKEN;
    try {
      await expect(createFlowLedger({ logger: { info() {}, warn() {} } })).rejects.toThrow(/requires the runtime sidecar/);
    } finally {
      for (const [key, value] of [[FLOW_LEDGER_MODE_ENV, saved.mode], ["SYNAX_RUNTIME_SIDECAR_SOCKET", saved.socket], ["SYNAX_RUNTIME_SIDECAR_TOKEN", saved.token]] as const) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  });

  it("sends every kernel write through the command port, not an in-process ledger", async () => {
    const operations: string[] = [];
    const ledger = await createFlowLedger({
      mode: "sidecar",
      logger: { info() {}, warn() {} },
      command: async (operation) => {
        operations.push(operation);
        throw new FlowLedgerError("kernel test stub", "VALIDATION");
      },
    });
    expect(ledger).toBeInstanceOf(SidecarFlowLedger);
    await expect(ledger.createChannel({ channel: channelInput(channelId(), undefined, "container"), members: [member("ag_a")] })).rejects.toBeInstanceOf(FlowLedgerError);
    await expect(ledger.append("ch_x", [peerDraft("ag_a", "ag_b", 5, "peer:over")])).rejects.toBeInstanceOf(FlowLedgerError);
    expect(operations).toEqual(["createChannel", "append"]);
  });

  it("does not silently construct a memory ledger when a command invoker is provided", async () => {
    const previous = process.env[FLOW_LEDGER_MODE_ENV];
    process.env[FLOW_LEDGER_MODE_ENV] = "sidecar";
    try {
      const calls: string[] = [];
      const ledger = await createFlowLedger({
        mode: "sidecar",
        logger: { info() {}, warn() {} },
        command: async (operation) => {
          calls.push(operation);
          throw new FlowLedgerError("kernel test stub", "UNAVAILABLE");
        },
      });
      expect(ledger).toBeInstanceOf(SidecarFlowLedger);
      await expect(ledger.listChannels()).rejects.toBeInstanceOf(FlowLedgerError);
      expect(calls).toContain("listChannels");
    } finally {
      if (previous === undefined) delete process.env[FLOW_LEDGER_MODE_ENV];
      else process.env[FLOW_LEDGER_MODE_ENV] = previous;
    }
  });
});

describe("production write entry inventory", () => {
  
  async function productionSources(): Promise<Array<{ file: string; text: string }>> {
    const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), "../../..");
    const out: Array<{ file: string; text: string }> = [];
    const walk = async (dir: string): Promise<void> => {
      for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          if (entry.name === "node_modules" || entry.name === "__tests__" || entry.name.startsWith(".")) continue;
          await walk(full);
        } else if (entry.name.endsWith(".ts") && !entry.name.endsWith(".test.ts") && !entry.name.endsWith(".d.ts")) {
          out.push({ file: path.relative(root, full), text: await fs.readFile(full, "utf8") });
        }
      }
    };
    await walk(root);
    return out;
  }

  it("reaches the sidecar ledger only through SidecarFlowLedger and builds a memory ledger only in the factory or the boot placeholder", async () => {
    const sources = await productionSources();
    expect(sources.length).toBeGreaterThan(100);
    const using = (pattern: RegExp) => sources.filter((s) => pattern.test(s.text)).map((s) => s.file).sort();
    
    expect(using(/\.flowCommand\(/)).toEqual(["modules/flow/sidecar-ledger.ts"]);
    
    expect(using(/type:\s*['"]flow_command['"]/)).toEqual(["infrastructure/runtime/ipc/sidecar-client.ts"]);
    
    expect(using(/new MemoryFlowLedger\(/)).toEqual(["composition/flow.ts", "modules/flow/ledger-factory.ts"]);
  });
});
