




import { describe, expect, it } from "vitest";
import {
  flowLiveKey,
  type FlowCard,
  type FlowCardActionKind,
  type FlowCardActionRequest,
  type FlowLiveEvent,
} from "../../../../../packages/contracts/flow.js";
import type { TerminalSessionView } from "../../../../../packages/contracts/terminal-session.js";

const TERMINAL_ACTIONS: FlowCardActionKind[] = ["takeover", "handback", "reply-secret"];

function view(): TerminalSessionView {
  return {
    sessionId: "tu_1",
    projectId: "p1",
    rootId: "p1",
    ownerSessionId: "session-1",
    transport: "ssh",
    drivability: "interactive",
    title: "ops@web-01",
    subtitle: "ssh · 10.0.8.12",
    terminalId: "pty_1",
    state: "live",
    leaseOwner: "agent",
    cursor: 12,
    idleMs: 400,
    capabilities: {
      tty: true,
      resize: true,
      sentinel: true,
      promptHints: ["password:"],
      secretSinks: ["stdin"],
      multiplex: false,
    },
    pendingKind: "credential",
    pendingSecret: {
      formId: "form_1",
      alg: "RSA-OAEP-256+A256GCM",
      publicKeySpkiB64: "c3BraQ==",
      expiresAt: "2026-11-25T00:10:00.000Z",
      label: "ops@web-01 password",
      masked: "••••",
      kind: "credential",
    },
    createdAt: "2026-11-25T00:00:00.000Z",
  };
}

describe("terminal session view", () => {
  it("carries terminalId, pendingKind and the masked pending form", () => {
    expect(view()).toMatchObject({
      terminalId: "pty_1",
      pendingKind: "credential",
      pendingSecret: {
        formId: "form_1",
        alg: "RSA-OAEP-256+A256GCM",
        publicKeySpkiB64: "c3BraQ==",
        expiresAt: "2026-11-25T00:10:00.000Z",
        label: "ops@web-01 password",
        masked: "••••",
      },
    });
  });

  it("stays JSON-serializable, and says nothing when nothing is pending", () => {
    const round = JSON.parse(JSON.stringify(view())) as TerminalSessionView;
    expect(round).toEqual(view());
    
    const { pendingKind: _kind, pendingSecret: _secret, ...idle } = view();
    expect(JSON.parse(JSON.stringify(idle))).not.toHaveProperty("pendingSecret");
  });
});

describe("terminal card contract", () => {
  it("accepts only persistable card state, never output", () => {
    const card = {
      cardId: "terminal:t1:tu_1",
      kind: "terminal",
      threadId: "t1",
      sourceId: "tu_1",
      revision: 1,
      state: "open",
      data: {
        projectId: "p1",
        sessionId: "tu_1",
        terminalId: "pty_1",
        title: "ops@web-01",
        subtitle: "ssh · 10.0.8.12",
        transport: "ssh",
        state: "live",
        leaseOwner: "agent",
        lastCommand: { command: "ls", exitCode: 0, durationMs: 12 },
        pendingKind: "credential",
      },
    } satisfies FlowCard;
    expect(card.kind).toBe("terminal");
    expect(card.data).not.toHaveProperty("lines");
  });

  it("adds the three actions without renaming an existing one", () => {
    expect(TERMINAL_ACTIONS).toEqual(["takeover", "handback", "reply-secret"]);
    
    const existing: FlowCardActionKind[] = ["allow", "deny", "pick", "answer", "skip", "approve", "retry", "merge"];
    expect(existing).toHaveLength(8);
    const sealed: FlowCardActionRequest = {
      action: "reply-secret",
      expectedRevision: 3,
      actionId: "act-1",
      secret: { formId: "form_1", ivB64: "aXY=", ctB64: "Y3Q=" },
    };
    expect(JSON.parse(JSON.stringify(sealed)).secret).toEqual({ formId: "form_1", ivB64: "aXY=", ctB64: "Y3Q=" });
  });

  it("keeps tail frames on the live channel, keyed per card", () => {
    const event: FlowLiveEvent = {
      type: "terminal.tail",
      channelId: "ch1",
      cardId: "terminal:t1:tu_1",
      lines: ["$ ls"],
      cursor: 9,
      truncated: false,
    };
    expect(flowLiveKey(event)).toBe("tail:terminal:t1:tu_1");
    
    expect(JSON.stringify(event)).not.toContain("seq");
  });
});
