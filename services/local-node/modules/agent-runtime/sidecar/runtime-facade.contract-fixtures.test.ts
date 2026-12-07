import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import {
  SESSION_PROTOCOL_VERSION,
  type SessionControlError,
  type SessionControlReceipt,
  type SessionStopPayload,
  type SessionSubmitContext,
  type SessionSubmitInput,
  type SessionSubmitPolicy,
  type SessionSubmitProvider,
  type SessionSubmitRequest,
  type SessionSubmitTool,
} from "./runtime-facade.js";





type ExactFieldList<T, K extends keyof T> = Exclude<keyof T, K> extends never ? true : never;

const SUBMIT_FIELDS = [
  "sessionId",
  "runId",
  "requestId",
  "protocolVersion",
  "mode",
  "input",
  "provider",
  "contextPolicy",
  "policy",
  "context",
  "tools",
  "persist",
  "runDocument",
  "epoch",
  "revision",
] as const satisfies readonly (keyof SessionSubmitRequest)[];
const SUBMIT_REQUIRED_FIELDS = [
  "protocolVersion",
  "sessionId",
  "input",
  "provider",
  "policy",
  "context",
  "persist",
] as const satisfies readonly (keyof SessionSubmitRequest)[];
const INPUT_FIELDS = [
  "message",
  "references",
  "contentParts",
  "messageSource",
  "model",
  "reasoningEffort",
] as const satisfies readonly (keyof SessionSubmitInput)[];
const POLICY_FIELDS = [
  "workspaceRoot",
  "access",
  "unrestricted",
  "approval",
  "unattended",
  "answerable",
  "rules",
] as const satisfies readonly (keyof SessionSubmitPolicy)[];
const CONTEXT_FIELDS = [
  "systemPrompt",
  "runtimeReminder",
  "beforeModelTools",
  "retainedSkills",
  "prompt",
  "skills",
  "memory",
  "flow",
  "references",
] as const satisfies readonly (keyof SessionSubmitContext)[];
const TOOL_FIELDS = [
  "name",
  "route",
  "description",
  "inputSchema",
  "modelSchema",
  "category",
  "mutability",
  "idleTimeoutMs",
] as const satisfies readonly (keyof SessionSubmitTool)[];
const PROVIDER_FIELDS = ["apiFormat", "model"] as const satisfies readonly (keyof SessionSubmitProvider)[];
const RECEIPT_FIELDS = [
  "sessionId",
  "runId",
  "loopId",
  "accepted",
] as const satisfies readonly (keyof SessionControlReceipt)[];
const STOP_FIELDS = ["loopId"] as const satisfies readonly (keyof SessionStopPayload)[];
const ERROR_FIELDS = ["code", "message"] as const satisfies readonly (keyof SessionControlError)[];

const submitFieldsComplete: ExactFieldList<
  SessionSubmitRequest,
  (typeof SUBMIT_FIELDS)[number]
> = true;
const inputFieldsComplete: ExactFieldList<SessionSubmitInput, (typeof INPUT_FIELDS)[number]> = true;
const policyFieldsComplete: ExactFieldList<SessionSubmitPolicy, (typeof POLICY_FIELDS)[number]> =
  true;
const contextFieldsComplete: ExactFieldList<
  SessionSubmitContext,
  (typeof CONTEXT_FIELDS)[number]
> = true;
const toolFieldsComplete: ExactFieldList<SessionSubmitTool, (typeof TOOL_FIELDS)[number]> = true;
const receiptFieldsComplete: ExactFieldList<
  SessionControlReceipt,
  (typeof RECEIPT_FIELDS)[number]
> = true;
const stopFieldsComplete: ExactFieldList<SessionStopPayload, (typeof STOP_FIELDS)[number]> = true;
const errorFieldsComplete: ExactFieldList<SessionControlError, (typeof ERROR_FIELDS)[number]> = true;

void [
  submitFieldsComplete,
  inputFieldsComplete,
  policyFieldsComplete,
  contextFieldsComplete,
  toolFieldsComplete,
  receiptFieldsComplete,
  stopFieldsComplete,
  errorFieldsComplete,
];

const FIXTURE_BASE = new URL(
  "../../../../../runtime-sidecar/src/session/fixtures/session-contract/",
  import.meta.url,
);

function fixture(name: string): Record<string, unknown> {
  return JSON.parse(readFileSync(new URL(name, FIXTURE_BASE), "utf8")) as Record<string, unknown>;
}

function record(value: unknown): Record<string, unknown> {
  return value as Record<string, unknown>;
}

function keys(value: Record<string, unknown> | object): string[] {
  return Object.keys(value).sort();
}

it("keeps submit-min to the required fields", () => {
  const submit = fixture("submit-min.json");

  expect(keys(submit)).toEqual([...SUBMIT_REQUIRED_FIELDS].sort());
  expect(submit.protocolVersion).toBe(SESSION_PROTOCOL_VERSION);
  expect(keys(record(submit.input))).toEqual(["message"]);
  expect(keys(record(submit.policy))).toEqual(["workspaceRoot"]);
  expect(keys(record(submit.context))).toEqual([]);
  expect(submit.persist).toBe(false);
});

it("makes submit-full cover every submit field", () => {
  const submit = fixture("submit-full.json") as unknown as SessionSubmitRequest;

  expect(keys(submit)).toEqual([...SUBMIT_FIELDS].sort());
  expect(submit.protocolVersion).toBe(SESSION_PROTOCOL_VERSION);
  expect(submit.mode).toBe("continue");
  expect(keys(submit.input)).toEqual([...INPUT_FIELDS].sort());
  expect(keys(submit.policy)).toEqual([...POLICY_FIELDS].sort());
  expect(keys(submit.context)).toEqual([...CONTEXT_FIELDS].sort());
  expect(submit.policy.access).toBe("readOnly");
  expect(submit.policy.approval).toBe("always");
  expect(submit.policy.answerable).toBe(true);
  expect(submit.tools).toHaveLength(3);
  
  
  const coveredToolFields = new Set(submit.tools.flatMap((tool) => keys(tool)));
  for (const tool of submit.tools) {
    for (const field of keys(tool)) {
      expect(TOOL_FIELDS as readonly string[]).toContain(field);
    }
  }
  expect([...coveredToolFields].sort()).toEqual([...TOOL_FIELDS].sort());
  for (const field of PROVIDER_FIELDS) expect(submit.provider).toHaveProperty(field);
  expect(submit.runDocument).toBeDefined();
  expect(submit.epoch).toBe(12);
  expect(submit.revision).toBe(7);
});

it("pins the stop, receipt and error payloads", () => {
  const stop = fixture("stop.json") as unknown as SessionStopPayload;
  expect(keys(stop)).toEqual([...STOP_FIELDS].sort());

  const receipt = fixture("receipt.json") as unknown as SessionControlReceipt;
  expect(keys(receipt)).toEqual([...RECEIPT_FIELDS].sort());
  expect(receipt.accepted).toBe(true);

  const error = fixture("error.json") as unknown as SessionControlError;
  expect(keys(error)).toEqual([...ERROR_FIELDS].sort());
  expect(error.code).toBe("PROTOCOL_VERSION_MISMATCH");
});
