





export const CLOSEOUT_REPORT_TOOL_ID = "closeout.report";

export const CLOSEOUT_STEP_KINDS = [
  "continue",
  "new_session",
  "navigate",
] as const;

export type CloseoutStepKind = (typeof CLOSEOUT_STEP_KINDS)[number];

export interface CloseoutStep {
  id: string;
  kind: CloseoutStepKind;
  
  label: string;
  
  title: string;
  primary?: boolean;
  
  prompt?: string;
  
  destination?: string;
}

export interface CloseoutFacts {
  files?: number;
  verifications?: { passed: number; failed: number };
}


export interface CloseoutDecision {
  stepId: string;
  kind: CloseoutStepKind;
  label: string;
  title: string;
  at: string;
  
  targetSessionId?: string;
}

export interface CloseoutReport {
  runId: string;
  
  recap: string;
  
  ask?: string;
  
  steps: CloseoutStep[];
  facts?: CloseoutFacts;
  createdAt: string;
  decision?: CloseoutDecision;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isStep(value: unknown): value is CloseoutStep {
  if (!isRecord(value)) return false;
  if (typeof value.id !== "string" || !value.id) return false;
  if (!CLOSEOUT_STEP_KINDS.includes(value.kind as CloseoutStepKind))
    return false;
  if (typeof value.label !== "string" || !value.label.trim()) return false;
  if (typeof value.title !== "string" || !value.title.trim()) return false;
  if (value.primary !== undefined && typeof value.primary !== "boolean")
    return false;
  if (value.prompt !== undefined && typeof value.prompt !== "string") return false;
  if (value.destination !== undefined && typeof value.destination !== "string")
    return false;
  return true;
}

export function isCloseoutReport(value: unknown): value is CloseoutReport {
  if (!isRecord(value)) return false;
  if (typeof value.runId !== "string" || !value.runId) return false;
  if (typeof value.createdAt !== "string" || !value.createdAt) return false;
  if (typeof value.recap !== "string" || !value.recap.trim()) return false;
  if (value.ask !== undefined && typeof value.ask !== "string") return false;
  if (!Array.isArray(value.steps) || !value.steps.every(isStep)) return false;
  if (value.facts !== undefined && !isRecord(value.facts)) return false;
  if (value.decision !== undefined && !isDecision(value.decision)) return false;
  return true;
}





export function toCloseoutReport(value: unknown): CloseoutReport | null {
  if (!isRecord(value)) return null;
  if (!Array.isArray(value.recap)) {
    return isCloseoutReport(value) ? value : null;
  }
  const recap = value.recap
    .filter((line): line is string => typeof line === "string" && !!line.trim())
    .map((line) => line.trim())
    .join(" ");
  if (!recap) return null;
  const migrated = { ...value, recap };
  return isCloseoutReport(migrated) ? migrated : null;
}

function isDecision(value: unknown): value is CloseoutDecision {
  return (
    isRecord(value) &&
    typeof value.stepId === "string" &&
    CLOSEOUT_STEP_KINDS.includes(value.kind as CloseoutStepKind) &&
    typeof value.label === "string" &&
    typeof value.title === "string" &&
    typeof value.at === "string" &&
    (value.targetSessionId === undefined ||
      typeof value.targetSessionId === "string")
  );
}
