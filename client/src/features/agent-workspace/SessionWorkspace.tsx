import { resolveSynaxMode } from "./synaxDisplay";
import "./agentControls.css";
import { memo, useMemo } from "react";
import { SessionTodoPanel } from "./SessionTodoPanel";
import { SessionCacheCard } from "./SessionCacheCard";
import { ContextCompositionBar, contextUsage } from "./ContextCompositionBar";
import { formatTokenCount } from "../../shared/lib/formatTokens";
import { formatModelDisplayName, useProviderNames } from "./useProviderNames";
import { ChevronRight, FilePlus, FileX, File, Users } from "@/shared/ui/icons";
import { Goal, FileEdit } from "lucide-react";
import { useShallow } from "zustand/react/shallow";
import { useAgentSessionStore } from "./state/agentSessionStore";
import type {
  AgentGoalStatus,
  AgentSession,
  SessionStats,
  TodoItem,
  AgentRunStep,
} from "../../adapters/transport/agentRuntime";
import { SessionInvocationUsagePanel } from "./SessionInvocationUsagePanel";
import { sessionRuntimeSelection } from "./sessionRuntimeSelection";
import type { AgentRun } from "../../adapters/transport/agentRuntime";
import { useLocale } from "../../shared/hooks/useLocale";
import { PlanHistoryPanel } from "./PlanHistoryPanel";

const STATUS_BADGE: Record<string, string> = {
  queued: "bg-primary/12 text-primary",
  running: "bg-[var(--color-run)]/15 text-[var(--color-run)]",
  waiting_permission: "bg-warning/15 text-warning",
  waiting_input: "bg-warning/15 text-warning",
  completed: "bg-success/15 text-success",
  failed: "bg-danger/15 text-danger",
  interrupted: "bg-foreground/10 text-foreground/70",
  cancelled: "bg-foreground/10 text-foreground/70",
};

interface FileChange {
  path: string;
  changeType: "added" | "modified" | "deleted" | "renamed" | "unknown";
}
const CHANGE_ICON = {
  added: FilePlus,
  modified: FileEdit,
  deleted: FileX,
  renamed: File,
  unknown: File,
};
const CHANGE_COLOR = {
  added: "text-success",
  modified: "text-warning",
  deleted: "text-danger",
  renamed: "text-muted-foreground",
  unknown: "text-muted-foreground",
};

export function SessionRuntimeStatus({
  stats,
  session,
  status,
}: {
  stats?: SessionStats | null;
  session?: AgentSession;
  steps: AgentRunStep[];
  status?: AgentSession["status"];
}) {
  const { locale } = useLocale();
  const compacting = useAgentSessionStore(
    (state) =>
      state.selectedSessionId === session?.id &&
      state.contextCompactionNotice?.status === "running",
  );
  const currentStatus = compacting
    ? "compacting"
    : (status ?? session?.status ?? stats?.status ?? "idle");

  const badgeClass =
    STATUS_BADGE[currentStatus] ?? "bg-secondary/70 text-foreground/80";
  const contextTokens = contextUsage(stats?.context);
  const contextTokensLabel = contextTokens.available
    ? formatTokenCount(contextTokens.total)
    : null;

  return (
    <span className="runtime-session-status inline-flex items-center gap-1.5">
      {contextTokensLabel && (
        <span
          className="tabular-nums text-[9px] text-muted-foreground/70"
          title={
            stats?.context?.stale
              ? locale === "zh"
                ? "上次请求上下文 Token"
                : "Last request context tokens"
              : locale === "zh"
                ? "最近请求上下文 Token"
                : "Latest request context tokens"
          }
        >
          {stats?.context?.stale
            ? locale === "zh"
              ? "上次 · "
              : "Last · "
            : ""}
          {contextTokensLabel}
        </span>
      )}
      <span
        className={`rounded px-1.5 py-0.5 text-[9px] font-medium ${badgeClass}`}
      >
        {currentStatus === "compacting"
          ? locale === "zh"
            ? "压缩中"
            : "Compacting"
          : currentStatus === "interrupted"
            ? locale === "zh" ? "已停止" : "Stopped"
          : currentStatus === "waiting_input"
            ? locale === "zh"
              ? "等待输入"
              : "Waiting for input"
            : currentStatus}
      </span>
    </span>
  );
}

export function SessionStatusCard({
  stats,
  session,
  runs = [],
  steps,
  status,
  showRuntimeStatus = true,
}: {
  stats: SessionStats;
  session?: AgentSession;
  runs?: AgentRun[];
  status?: AgentSession["status"];
  steps: AgentRunStep[];
  todos?: TodoItem[];
  showRuntimeStatus?: boolean;
}) {
  const { locale } = useLocale();
  const runtime = sessionRuntimeSelection(session, runs, steps);
  const providers = useProviderNames();
  const modelLabel = formatModelDisplayName(runtime.model, providers);

  return (
    <div className="runtime-status-details border-b border-border/40 px-2 py-2 space-y-2">
      {showRuntimeStatus && (
        <SessionRuntimeStatus
          stats={stats}
          session={session}
          steps={steps}
          status={status}
        />
      )}
      <div className="flex items-center justify-between text-[9px] text-muted-foreground">
        <span>{locale === "zh" ? "运行轮次" : "Execution rounds"}</span>
        <span className="tabular-nums text-foreground/80">
          {stats.roundCount ?? steps.length}
        </span>
      </div>
      <div className="flex items-center justify-between text-[9px] text-muted-foreground">
        <span title={locale === "zh" ? "已完成轮次的总步数 ÷ 已完成轮次数" : "Total steps in completed runs divided by completed runs"}>
          {locale === "zh" ? "平均每轮完成步数" : "Average steps per completed run"}
        </span>
        <span className="tabular-nums text-foreground/80">
          {stats.averageStepsPerCompletedRun?.toFixed(1) ?? "—"}
        </span>
      </div>
      <ContextCompositionBar
        context={stats.context}
        contextLimit={stats.contextLimit}
        contextLimitKnown={stats.contextLimitKnown !== false}
      />
      <SessionCacheCard cache={stats.cache} usage={stats.usage} coverage={stats.coverage} />
      <dl className="space-y-1 text-[9px] text-muted-foreground">
        <div className="flex items-center justify-between gap-2">
          <dt>LLM</dt>
          <dd
            className="truncate text-foreground/80"
            title={runtime.model ?? undefined}
          >
            {modelLabel ?? "—"}
          </dd>
        </div>
        <div className="flex items-center justify-between gap-2">
          <dt>Effort</dt>
          <dd className="text-foreground/80">
            {runtime.reasoningEffort ?? "—"}
          </dd>
        </div>
      </dl>
      <div className="flex items-center gap-3 text-[9px] text-muted-foreground">
        {stats.activeSubAgentCount > 0 && (
          <span className="flex items-center gap-1">
            <Users size={9} />
            {stats.activeSubAgentCount} active
          </span>
        )}
      </div>
    </div>
  );
}

const GOAL_STATUS_LABELS: Record<AgentGoalStatus, [string, string]> = {
  active: ["进行中的目标", "Goal in progress"],
  paused: ["已暂停的目标", "Goal paused"],
  done: ["已完成的目标", "Goal completed"],
  blocked: ["受阻的目标", "Goal blocked"],
};

export function SessionModeSummary({ session }: { session: AgentSession }) {
  const { locale } = useLocale();
  const zh = locale === "zh";
  const { goal: storedGoal, plan, specialist } = session.sessionMetadata ?? {};
  const goal = resolveSynaxMode(session) === "goal" ? storedGoal : undefined;
  const snapshot =
    specialist && typeof specialist === "object"
      ? (specialist as Record<string, unknown>)
      : null;
  const name = typeof snapshot?.name === "string" ? snapshot.name : null;
  const role = typeof snapshot?.role === "string" ? snapshot.role : null;
  if (!goal && !plan && !name && !role) return null;
  const title = goal?.objective ?? plan?.title ?? name ?? role;
  const status = goal
    ? (GOAL_STATUS_LABELS[goal.status]?.[zh ? 0 : 1] ?? goal.status)
    : plan
      ? plan.status === "approved"
        ? zh
          ? "已批准"
          : "Approved"
        : plan.status === "saved"
          ? zh
            ? "已保存，等待执行指令"
            : "Saved, awaiting execution instruction"
          : zh
            ? "草稿"
            : "Draft"
      : null;
  return (
    <details
      key={session.id}
      className="agent-summary"
      aria-label={zh ? "会话目标和角色" : "Session goal and specialist"}
    >
      <summary>
        <ChevronRight
          size={11}
          aria-hidden
          className="agent-disclosure-arrow"
        />
        <span className="agent-summary-icon" aria-hidden="true">
          <Goal size={15} />
        </span>
        {status && (
          <span role="status" className="agent-summary-status">
            {status}
          </span>
        )}
        <span className="agent-summary-title" title={title ?? undefined}>
          {title}
        </span>
      </summary>
      <div className="agent-context-body space-y-2">
        {(name || role) && (
          <p>
            <strong className="font-medium">
              {zh ? "专家：" : "Specialist: "}
              {name}
            </strong>
            {role && <span> — {role}</span>}
          </p>
        )}
        {plan && (
          <>
            <p>
              {zh ? "计划" : "Plan"} v{plan.revision}: {plan.title}
            </p>
            {Array.isArray(plan.steps) && plan.steps.length > 0 && (
              <ol className="list-decimal space-y-1 ps-5 text-foreground/80">
                {plan.steps.slice(0, 12).map((step, index) => (
                  <li key={step.id ?? index}>
                    {step.title}
                    {step.description ? ` — ${step.description}` : ""}
                  </li>
                ))}
              </ol>
            )}
            {Array.isArray(plan.acceptanceCriteria) && plan.acceptanceCriteria.length > 0 && (
              <div>
                <strong className="font-medium">
                  {zh ? "验收标准" : "Acceptance criteria"}
                </strong>
                <ul className="list-disc space-y-1 ps-5 text-foreground/80">
                  {plan.acceptanceCriteria.slice(0, 12).map((criterion) => (
                    <li key={criterion}>{criterion}</li>
                  ))}
                </ul>
              </div>
            )}
            {typeof plan.revision === "number" && (
              <PlanHistoryPanel
                session={session}
                currentRevision={plan.revision}
              />
            )}
          </>
        )}
        {goal && (
          <>
            <p className="whitespace-pre-wrap text-foreground/85">
              {goal.objective}
            </p>
          </>
        )}
      </div>
      {goal?.reason && (
        <p className="pb-1 text-[11px] leading-relaxed text-warning">
          {goal.reason}
        </p>
      )}
    </details>
  );
}

function FilesCard({ files }: { files: FileChange[] }) {
  if (files.length === 0) return null;
  return (
    <div className="px-2 py-2">
      <div className="text-[9px] font-medium uppercase tracking-wider text-muted-foreground mb-1">
        Files ({files.length})
      </div>
      <ul className="space-y-0.5">
        {files.map((f) => {
          const Icon = CHANGE_ICON[f.changeType];
          return (
            <li
              key={f.path}
              className="flex items-center gap-1.5 font-mono text-[10px]"
            >
              <Icon
                size={10}
                className={`shrink-0 ${CHANGE_COLOR[f.changeType]}`}
              />
              <span className="truncate text-foreground/80" title={f.path}>
                {f.path.split("/").pop()}
              </span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

export const SessionWorkspace = memo(function SessionWorkspace() {
  const session = useAgentSessionStore((s) =>
    s.sessions.find((item) => item.id === s.selectedSessionId),
  );
  const {
    events,
    sessionStats,
    sessionTodos,
    sessionInvocationUsage,
    steps,
    runs,
  } = useAgentSessionStore(
    useShallow((s) => ({
      events: s.events,
      sessionStats: s.sessionStats,
      sessionTodos: s.sessionTodos,
      sessionInvocationUsage: s.sessionInvocationUsage,
      steps: s.steps,
      runs: s.runs,
    })),
  );

  const fileChanges = useMemo<FileChange[]>(() => {
    const paths = new Map<string, FileChange>();
    for (const item of events) {
      const p = (item as { payload: Record<string, unknown> }).payload;
      if ((p?.mutability as string) !== "write") continue;
      const input = (p.inputSummary as string) ?? "";
      const match = input.match(/^(\S+)/);
      if (match)
        paths.set(match[1], { path: match[1], changeType: "modified" });
    }
    return [...paths.values()];
  }, [events]);

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto text-[10px]">
      {session && <SessionModeSummary session={session} />}
      <SessionTodoPanel items={sessionTodos} />
      {sessionStats && (
        <SessionStatusCard
          stats={sessionStats}
          session={session}
          runs={runs}
          steps={steps}
        />
      )}
      {sessionInvocationUsage && (
        <SessionInvocationUsagePanel usage={sessionInvocationUsage} />
      )}
      <FilesCard files={fileChanges} />
    </div>
  );
});
