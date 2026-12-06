import {
  agentRuntimeApi,
  type AgentSession,
} from "../../../adapters/transport/agentRuntime";
import type {
  CloseoutDecision,
  CloseoutReport,
  CloseoutStep,
} from "../../../../../packages/contracts/closeout";
import { useNotificationStore } from "../../../shared/state/notificationStore";
import { sessionPath } from "../sessionRoutes";
import { useAgentSessionStore } from "../state/agentSessionStore";
import { closeoutFactsText } from "./closeoutModel";

export interface StartCloseoutStepInput {
  session: AgentSession;
  report: CloseoutReport;
  step: CloseoutStep;
  navigate: (to: string) => void;
  zh: boolean;
}

function sourceTitle(session: AgentSession): string {
  const title = session.title?.trim();
  if (title) return title;
  return session.prompt.trim().slice(0, 60) || session.id;
}





export function closeoutBrief(
  session: AgentSession,
  report: CloseoutReport,
  prompt: string,
  zh: boolean,
): string {
  const facts = closeoutFactsText(report.facts, zh);
  return [
    zh ? "# 交接说明" : "# Handoff",
    "",
    zh
      ? `来自会话「${sourceTitle(session)}」。`
      : `From the session "${sourceTitle(session)}".`,
    "",
    report.recap,
    ...(facts ? ["", zh ? `事实：${facts}` : `Facts: ${facts}`] : []),
    "",
    zh ? "## 任务" : "## Task",
    prompt,
  ].join("\n");
}


function rememberDecision(
  session: AgentSession,
  report: CloseoutReport,
  step: CloseoutStep,
  targetSessionId?: string,
): void {
  const decision: CloseoutDecision = {
    stepId: step.id,
    kind: step.kind,
    label: step.label,
    title: step.title,
    at: new Date().toISOString(),
    ...(targetSessionId ? { targetSessionId } : {}),
  };
  const updated: CloseoutReport = { ...report, decision };
  const store = useAgentSessionStore.getState();
  const current = store.sessions.find((item) => item.id === session.id) ?? session;
  const metadata = current.sessionMetadata ?? {};
  const history = metadata.closeouts;
  const closeouts = {
    ...(history && typeof history === "object" && !Array.isArray(history)
      ? (history as Record<string, unknown>)
      : {}),
    [report.runId]: updated,
  };
  const latestRunId =
    metadata.closeout &&
    typeof metadata.closeout === "object" &&
    "runId" in metadata.closeout
      ? (metadata.closeout as { runId?: unknown }).runId
      : undefined;
  store.patchSession(session.id, {
    sessionMetadata: {
      ...metadata,
      closeouts,
      ...(latestRunId === report.runId ? { closeout: updated } : {}),
    },
  });
  void agentRuntimeApi
    .recordCloseoutDecision(session.id, report.runId, {
      stepId: step.id,
      ...(targetSessionId ? { targetSessionId } : {}),
    })
    .catch((error: unknown) => {
      useNotificationStore.getState().push({
        type: "error",
        message: error instanceof Error ? error.message : String(error),
      });
    });
}








export async function startCloseoutStep(
  input: StartCloseoutStepInput,
): Promise<void> {
  const { session, report, step, navigate, zh } = input;
  const store = useAgentSessionStore.getState();

  if (step.kind === "navigate") {
    const destination = step.destination?.trim();
    if (!destination) throw new Error("Closeout step has no destination.");
    rememberDecision(session, report, step);
    if (destination.startsWith("/")) navigate(destination);
    else window.open(destination, "_blank", "noopener,noreferrer");
    return;
  }

  const prompt = step.prompt?.trim();
  if (!prompt) throw new Error("Closeout step has no prompt.");

  if (step.kind === "continue") {
    await store.sendSessionMessage(session.id, {
      message: prompt,
      messageSource: "system_injection",
    });
    rememberDecision(session, report, step);
    return;
  }

  const brief = closeoutBrief(session, report, prompt, zh);
  const contentParts = [
    { type: "text" as const, text: brief, attachmentName: "交接说明.md" },
  ];
  const created = await store.submitSessionDraft(session.projectId, {
    message: prompt,
    prompt,
    contentParts,
    backendId: "native",
    mode: "chat",
    
    sessionMetadata: { hideInitialPrompt: true },
  });
  await store.sendSessionMessage(created.id, {
    message: prompt,
    contentParts,
    messageSource: "system_injection",
  });
  rememberDecision(session, report, step, created.id);
  navigate(sessionPath(session.projectId, created.id));
}
