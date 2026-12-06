import {
  toCloseoutReport,
  type CloseoutDecision,
  type CloseoutFacts,
  type CloseoutReport,
  type CloseoutStep,
  type CloseoutStepKind,
} from "../../../../packages/contracts/closeout.js";
import type { ToolCallRecord } from "./contracts.js";
import { agentRuntimeStore } from "./session-store.js";
import { nowIso } from "./runtime-ids.js";










export interface RawCloseoutStep {
  kind: string;
  label: string;
  title: string;
  primary?: boolean;
  prompt?: string;
  destination?: string;
}

export interface RawCloseout {
  recap: string;
  ask?: string;
  steps: RawCloseoutStep[];
}


const STEP_LIMIT = 2;
const STEP_KINDS = new Set<string>(["continue", "new_session", "navigate"]);

function allowedDestination(value: string | undefined): string | null {
  const text = value?.trim();
  if (!text) return null;
  if (text.startsWith("/") && !text.startsWith("//")) return text;
  if (/^https?:\/\//i.test(text)) return text;
  return null;
}

export function normalizeCloseoutSteps(
  raw: readonly RawCloseoutStep[],
): CloseoutStep[] {
  const steps: CloseoutStep[] = [];
  for (const item of raw) {
    if (steps.length >= STEP_LIMIT) break;
    if (!STEP_KINDS.has(item.kind)) continue;
    const kind = item.kind as CloseoutStepKind;
    const label = item.label?.trim();
    const title = item.title?.trim();
    if (!label || !title) continue;
    if (kind === "navigate") {
      const destination = allowedDestination(item.destination);
      if (!destination) continue;
      steps.push({
        id: `s${steps.length + 1}`,
        kind,
        label,
        title,
        destination,
        ...(item.primary ? { primary: true } : {}),
      });
      continue;
    }
    const prompt = item.prompt?.trim();
    if (!prompt) continue;
    steps.push({
      id: `s${steps.length + 1}`,
      kind,
      label,
      title,
      prompt,
      ...(item.primary ? { primary: true } : {}),
    });
  }
  
  const primary = steps.findIndex((step) => step.primary);
  steps.forEach((step, index) => {
    step.primary = index === (primary >= 0 ? primary : 0);
  });
  return steps;
}

type ToolCallLike = Pick<
  ToolCallRecord,
  "toolId" | "status" | "inputRef" | "outputRef"
>;

let readToolCalls: (runId: string) => readonly ToolCallLike[] = (runId) =>
  agentRuntimeStore.listRunToolCalls(runId);


export function setCloseoutToolCallReader(
  reader: (runId: string) => readonly ToolCallLike[],
): void {
  readToolCalls = reader;
}

function pathsFrom(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const paths: string[] = [];
  for (const item of value) {
    if (typeof item === "string" && item.trim()) paths.push(item.trim());
    else if (
      item &&
      typeof item === "object" &&
      typeof (item as { path?: unknown }).path === "string" &&
      (item as { path: string }).path.trim()
    )
      paths.push((item as { path: string }).path.trim());
  }
  return paths;
}

function pathFromRecord(value: unknown): string | null {
  if (!value || typeof value !== "object") return null;
  const record = value as { path?: unknown; file_path?: unknown };
  const path = typeof record.file_path === "string" ? record.file_path : record.path;
  return typeof path === "string" && path.trim() ? path.trim() : null;
}





export function factsFromToolCalls(
  calls: readonly ToolCallLike[],
): CloseoutFacts {
  const files = new Set<string>();
  let passed = 0;
  let failed = 0;
  for (const call of calls) {
    if (call.status !== "completed") continue;
    if (call.toolId === "file.write" || call.toolId === "file.delete") {
      const path = pathFromRecord(call.inputRef) ?? pathFromRecord(call.outputRef);
      if (path) files.add(path);
      continue;
    }
    if (call.toolId === "file.edit" || call.toolId === "file.multi_edit") {
      if ((call.outputRef as { changed?: boolean } | null)?.changed === false) continue;
      const path = pathFromRecord(call.inputRef) ?? pathFromRecord(call.outputRef);
      if (path) files.add(path);
      continue;
    }
    if (call.toolId === "file.generate") {
      const output = call.outputRef as { files?: unknown } | null;
      pathsFrom(output?.files).forEach((path) => files.add(path));
      continue;
    }
    if (call.toolId === "verification.run") {
      const exitCode = (call.outputRef as { exitCode?: unknown } | null)
        ?.exitCode;
      if (exitCode === 0) passed += 1;
      else if (typeof exitCode === "number") failed += 1;
    }
  }
  const facts: CloseoutFacts = {};
  if (files.size > 0) facts.files = files.size;
  if (passed + failed > 0) facts.verifications = { passed, failed };
  return facts;
}


function oneSentence(text: string): string {
  const trimmed = text.trim();
  const sentences = trimmed.match(/[^。！？!?]+[。！？!?]/g) ?? [trimmed];
  return (sentences.find((sentence) => /[？?]/.test(sentence)) ?? sentences[0])
    .trim();
}

export function buildCloseoutReport(input: {
  runId: string;
  recap: string;
  ask?: string;
  steps: CloseoutStep[];
}): CloseoutReport {
  return {
    runId: input.runId,
    recap: input.recap.trim().replace(/\s*\n+\s*/g, " "),
    ...(input.ask?.trim() ? { ask: oneSentence(input.ask) } : {}),
    steps: input.steps,
    facts: factsFromToolCalls(readToolCalls(input.runId)),
    createdAt: nowIso(),
  };
}


const MAX_CLOSEOUT_HISTORY = 10;

const byCreatedAt = (a: CloseoutReport, b: CloseoutReport) =>
  a.createdAt.localeCompare(b.createdAt);


function withoutPrompts(report: CloseoutReport): CloseoutReport {
  if (!report.steps.some((step) => step.prompt)) return report;
  return {
    ...report,
    steps: report.steps.map(({ prompt: _prompt, ...step }) => step),
  };
}


export function readCloseoutReports(
  metadata: Record<string, unknown> | null | undefined,
): CloseoutReport[] {
  const reports: CloseoutReport[] = [];
  const history = metadata?.closeouts;
  if (history && typeof history === "object" && !Array.isArray(history))
    for (const item of Object.values(history as Record<string, unknown>)) {
      const report = toCloseoutReport(item);
      if (report) reports.push(report);
    }
  const latest = toCloseoutReport(metadata?.closeout);
  if (latest && !reports.some((report) => report.runId === latest.runId))
    reports.push(latest);
  return reports.sort(byCreatedAt);
}

export function persistCloseoutReport(
  sessionId: string,
  report: CloseoutReport,
): void {
  const session = agentRuntimeStore.getSession(sessionId);
  const history = [
    ...readCloseoutReports(session.sessionMetadata).filter(
      (item) => item.runId !== report.runId,
    ),
    report,
  ]
    .sort(byCreatedAt)
    .slice(-MAX_CLOSEOUT_HISTORY);
  const closeouts = Object.fromEntries(
    history.map((item) => [
      item.runId,
      item.runId === report.runId ? item : withoutPrompts(item),
    ]),
  );
  agentRuntimeStore.updateSessionMetadata(sessionId, {
    closeout: report,
    closeouts,
  });
}

export interface CloseoutDecisionInput {
  stepId: string;
  targetSessionId?: string;
}


export function recordCloseoutDecision(
  sessionId: string,
  runId: string,
  input: CloseoutDecisionInput,
): CloseoutReport | null {
  const session = agentRuntimeStore.getSession(sessionId);
  const reports = readCloseoutReports(session.sessionMetadata);
  const report = reports.find((item) => item.runId === runId);
  const step = report?.steps.find((item) => item.id === input.stepId);
  if (!report || !step) return null;
  const decision: CloseoutDecision = {
    stepId: step.id,
    kind: step.kind,
    label: step.label,
    title: step.title,
    at: nowIso(),
    ...(input.targetSessionId
      ? { targetSessionId: input.targetSessionId }
      : {}),
  };
  const updated = withoutPrompts({ ...report, decision });
  const history = reports
    .map((item) => (item.runId === runId ? updated : withoutPrompts(item)))
    .sort(byCreatedAt)
    .slice(-MAX_CLOSEOUT_HISTORY);
  const closeouts = Object.fromEntries(
    history.map((item) => [item.runId, item]),
  );
  const latest = toCloseoutReport(session.sessionMetadata?.closeout);
  agentRuntimeStore.updateSessionMetadata(sessionId, {
    closeouts,
    ...(latest && latest.runId === runId ? { closeout: updated } : {}),
  });
  return updated;
}
