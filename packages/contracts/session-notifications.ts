const notificationKinds = [
  "completed",
  "input",
  "approval",
  "failed",
  "paused",
  "interrupted",
  "cancelled",
] as const;

export type SessionNotificationKind = (typeof notificationKinds)[number];
export const SESSION_NOTIFICATION_KINDS: readonly SessionNotificationKind[] = notificationKinds;

export interface SessionNotificationTarget {
  projectId: string;
  sessionId: string;
  kind: SessionNotificationKind;
}

export interface SessionNotificationPayload extends SessionNotificationTarget {
  id: string;
  title: string;
  body: string;
}


export interface SessionNotificationSource {
  id: string;
  projectId: string;
  parentSessionId?: string | null;
  status: string;
  title?: string | null;
  completedAt?: string | null;
  pendingResumeToken?: string | null;
  resultSummary?: string | null;
  blockedReason?: string | null;
}






const NOTIFIABLE_STATUSES: ReadonlyMap<string, SessionNotificationKind> = new Map<
  string,
  SessionNotificationKind
>([
  ["waiting_input", "input"],
  ["waiting_permission", "approval"],
  ["completed", "completed"],
  ["failed", "failed"],
  ["paused", "paused"],
  ["interrupted", "interrupted"],
  ["cancelled", "cancelled"],
]);

const WAITING_STATUSES = new Set(["waiting_input", "waiting_permission"]);

export function isSessionNotificationKind(
  value: unknown,
): value is SessionNotificationKind {
  return SESSION_NOTIFICATION_KINDS.includes(value as SessionNotificationKind);
}

export function notificationKind(
  status: string,
): SessionNotificationKind | undefined {
  return NOTIFIABLE_STATUSES.get(status);
}






export function notificationMarker(
  status: string,
  value: { completedAt?: unknown; pendingResumeToken?: unknown },
): string | undefined {
  const token = WAITING_STATUSES.has(status)
    ? value.pendingResumeToken
    : value.completedAt;
  return typeof token === "string" && token ? token : undefined;
}











export function quietSessionNotification(
  session: {
    parentSessionId?: string | null;
    sessionMetadata?: Record<string, unknown> | null;
  },
  kind: SessionNotificationKind,
): boolean {
  if (session.parentSessionId) return kind !== "input" && kind !== "approval";
  if (kind === "completed" && session.sessionMetadata?.backgroundTaskWatch) return true;
  return kind === "paused" && Boolean(session.sessionMetadata?.manualStop);
}

const text = (value: string | null | undefined, limit: number) =>
  Array.from(
    (value ?? "")
      .replace(/```[\s\S]*?```/g, " ")
      .replace(/[#*_`]/g, "")
      .replace(/\s+/g, " ")
      .trim(),
  )
    .slice(0, limit)
    .join("");

export function sessionNotificationPayload(
  session: SessionNotificationSource,
  kind: SessionNotificationKind,
  locale: "zh" | "en",
  sequence: number,
): SessionNotificationPayload {
  const zh = locale === "zh";
  const labels = zh
    ? {
        completed: "会话已完成",
        input: "需要你提供输入",
        approval: "需要你审批",
        failed: "会话执行失败",
        paused: "会话已暂停",
        interrupted: "会话已中断",
        cancelled: "会话已取消",
      }
    : {
        completed: "Session completed",
        input: "Your input is needed",
        approval: "Approval required",
        failed: "Session failed",
        paused: "Session paused",
        interrupted: "Session interrupted",
        cancelled: "Session canceled",
      };
  const fallback = zh
    ? {
        completed: "点击查看执行结果。",
        input: "点击打开会话并回答问题。",
        approval: "点击查看待确认的操作。",
        failed: "点击查看详情并继续处理。",
        paused: "点击查看进度，可随时继续。",
        interrupted: "点击查看中断前的执行结果。",
        cancelled: "点击查看详情。",
      }
    : {
        completed: "Open the session to view the result.",
        input: "Open the session to answer the pending question.",
        approval: "Open the session to review the operation.",
        failed: "Open the session for details.",
        paused: "Open the session to review it and resume when ready.",
        interrupted: "Open the session to review where it stopped.",
        cancelled: "Open the session for details.",
      };
  const title = text(session.title, 100);
  const summary = text(
    kind === "completed"
      ? session.resultSummary
      : (session.blockedReason ?? session.resultSummary),
    240,
  );
  return {
    id: `${session.id}:${kind}:${session.pendingResumeToken ?? session.completedAt ?? sequence}`,
    projectId: session.projectId,
    sessionId: session.id,
    kind,
    title:
      title && !/^new (session|chat|agent)$/i.test(title)
        ? title
        : `Synax · ${labels[kind]}`,
    body: summary || fallback[kind],
  };
}
