import {
  createCipheriv,
  createPublicKey,
  diffieHellman,
  generateKeyPairSync,
  hkdfSync,
  randomBytes,
} from "node:crypto";
import { randomBytes as randomBytesForId } from "node:crypto";
import os from "node:os";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { terminalManager } from "../../infrastructure/terminals/terminal-manager.js";
import { TerminalUseService, type TerminalUseCaller } from "./session-service.js";










const SECRET = "corr3ct-horse-battery";
const caller: TerminalUseCaller = {
  sessionId: "chat-credentials",
  projectId: "terminal-use-credentials",
  workDir: os.tmpdir(),
  rootId: "primary",
};
let service: TerminalUseService;
const opened: string[] = [];

beforeEach(() => {
  vi.stubEnv("SYNAX_RUNTIME_SIDECAR_STREAM", "");
  vi.stubEnv("SYNAX_RUNTIME_SIDECAR_SOCKET", "");
  vi.stubEnv("SYNAX_RUNTIME_SIDECAR_TOKEN", "");
  service = new TerminalUseService({
    manager: terminalManager,
    newSessionId: () => `tu_${randomBytesForId(6).toString("hex")}`,
    
    secretWaitMs: 50,
  });
});
afterEach(async () => {
  for (const sessionId of opened.splice(0)) await service.close(caller, sessionId).catch(() => {});
  await terminalManager.shutdown();
  vi.unstubAllEnvs();
});


function seal(form: { formId: string; publicKeySpkiB64: string }, value: string) {
  const hostKey = createPublicKey({
    key: Buffer.from(form.publicKeySpkiB64, "base64"),
    format: "der",
    type: "spki",
  });
  const pair = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const shared = diffieHellman({ privateKey: pair.privateKey, publicKey: hostKey });
  const key = Buffer.from(
    hkdfSync(
      "sha256",
      shared,
      Buffer.from(form.formId, "utf8"),
      Buffer.from("terminal-use/v1", "utf8"),
      32,
    ),
  );
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const ciphertext = Buffer.concat([
    cipher.update(Buffer.from(JSON.stringify({ value }), "utf8")),
    cipher.final(),
  ]);
  const spki = pair.publicKey.export({ format: "der", type: "spki" }) as Buffer;
  return {
    ivB64: iv.toString("base64"),
    ctB64: Buffer.concat([ciphertext, cipher.getAuthTag()]).toString("base64"),
    clientPublicKeyB64: spki.toString("base64"),
  };
}


async function readUntil(sessionId: string, needle: string, timeoutMs = 10_000) {
  let cursor = 0;
  let seen = "";
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const read = await service.read(caller, sessionId, { cursor });
    seen += `${read.lines.join("\n")}\n`;
    cursor = read.cursor;
    if (seen.includes(needle)) return seen;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`Never saw ${needle}. Frames: ${seen}`);
}

async function openPasswordProgram(peer = "primary") {
  const view = await service.open(caller, {
    transport: "program",
    argv: [
      "/bin/sh",
      "-c",
      
      "printf 'Password: '; IFS= read -r typed; if [ \"$typed\" = \"$EXPECTED\" ]; then echo ACCEPTED; else echo DENIED; fi; sleep 60",
      
      peer,
    ],
    cwd: os.tmpdir(),
    env: { EXPECTED: SECRET },
    title: "password prompt",
  });
  opened.push(view.sessionId);
  return view;
}

describe.skipIf(process.platform === "win32")("terminal-use credentials end to end", () => {
  it("binds a slot, accepts a sealed answer and types it through the placeholder", async () => {
    const view = await openPasswordProgram();
    await readUntil(view.sessionId, "Password:");

    const bound = service.secret(caller, view.sessionId, { kind: "password", label: "login password" });
    expect(bound).toMatchObject({ slotId: expect.stringMatching(/^slot_[a-z0-9]{8}$/), label: "login password" });
    
    expect(JSON.stringify(bound)).not.toContain(SECRET);
    expect((await service.info(caller, view.sessionId)).pendingKind).toBe("credential");

    const sealed = seal(bound.form, SECRET);
    const handle = service.answer(caller, view.sessionId, { formId: bound.form.formId, ...sealed });
    expect(handle.slotId).toBe(bound.slotId);
    expect((await service.info(caller, view.sessionId)).pendingKind).toBeUndefined();

    const written = await service.write(caller, view.sessionId, {
      data: `{{secret:${bound.slotId}}}\n`,
      secretSlot: bound.slotId,
    });
    expect(written.ok).toBe(true);

    const frames = await readUntil(view.sessionId, "ACCEPTED");
    expect(frames).toContain("Password:");
    expect(frames).toContain("ACCEPTED");
    
    expect(frames).not.toContain(SECRET);
    const persisted = JSON.stringify(terminalManager.get(view.terminalId));
    expect(persisted).not.toContain(SECRET);
  }, 60_000);

  it("refuses an unanswered slot with SECRET_REQUIRED instead of typing a placeholder", async () => {
    const view = await openPasswordProgram();
    await readUntil(view.sessionId, "Password:");
    const bound = service.secret(caller, view.sessionId, { kind: "password" });
    await expect(
      service.write(caller, view.sessionId, { data: `{{secret:${bound.slotId}}}\n`, secretSlot: bound.slotId }),
    ).rejects.toMatchObject({ code: "SECRET_REQUIRED", status: 428 });
    const frames = await service.read(caller, view.sessionId, { cursor: 0 });
    expect(frames.lines.join("\n")).not.toContain("{{secret:");
  }, 60_000);

  it("rejects another session's slot and forgets a session's slots when it closes", async () => {
    const mine = await openPasswordProgram("peer-a");
    const other = await openPasswordProgram("peer-b");
    expect(other.sessionId).not.toBe(mine.sessionId);
    await readUntil(mine.sessionId, "Password:");
    const foreign = service.secret(caller, other.sessionId, { kind: "password" });
    await expect(
      service.write(caller, mine.sessionId, { data: `{{secret:${foreign.slotId}}}\n`, secretSlot: foreign.slotId }),
    ).rejects.toMatchObject({ code: "SECRET_FOREIGN", status: 403 });

    const own = service.secret(caller, mine.sessionId, { kind: "password" });
    expect(() => service.vault.view(own.slotId, mine.sessionId)).not.toThrow();
    await service.close(caller, mine.sessionId);
    opened.splice(opened.indexOf(mine.sessionId), 1);
    
    expect(() => service.vault.view(own.slotId, mine.sessionId)).toThrow();
  }, 60_000);
});
