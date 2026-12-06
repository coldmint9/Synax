import { ChevronRight } from "@/shared/ui/icons";
import { ArrowUpRight } from "lucide-react";
import { useId, useRef, useState, useSyncExternalStore } from "react";
import type { ReactNode } from "react";
import type {
  SuperGraph,
  SuperNode,
  SuperNodeStatus,
} from "../../../../packages/contracts/super-coding";
import { useLocale } from "../../shared/hooks/useLocale";
import { secondSnapshot, subscribeSecond } from "../../shared/core/secondClock";
import type { AgentSession } from "../../adapters/transport/agentRuntime";
import { formatRunDuration } from "./ActivityRunClock";
import { isSubagentActive } from "./subagentInteractions";
import type { PendingSubagentCard } from "./subagentCallMatch";
import { subagentTaskTitle } from "./subagentTaskTitle";
import { SubagentControls } from "./SubagentControls";
import { getSubagentRole, subagentStatusKey } from "./SubagentIdentity";
import { SubagentInteractionSummary } from "./SubagentInteractionSummary";
import { SubSessionApproval } from "./SubSessionApproval";
import { SubSessionForm } from "./SubSessionForm";
import { useSuperGraph } from "./super-coding/useSuperGraph";

interface Props {
  session: AgentSession;
  onExpand?: (sessionId: string) => void;
}

function isWaitingOnUser(status: string): boolean {
  return status === "waiting_input" || status === "waiting_permission";
}


function workflowNodeOf(
  runs: SuperGraph[],
  childSessionId: string,
): { run: SuperGraph; node: SuperNode } | null {
  for (const run of runs) {
    const node = run.nodes.find(
      (entry) => entry.childSessionId === childSessionId,
    );
    if (node) return { run, node };
  }
  return null;
}






function workflowCardTitle(node: SuperNode): string {
  const id = node.id.trim();
  if (/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(id) && /[-_.]/.test(id)) return id;
  const title = node.title.trim();
  if (/^[\x20-\x7E]+$/.test(title)) return title;
  return title || id;
}

type WorkflowCellState = "active" | "done" | "failed" | "cancelled" | "idle";


interface WorkflowStep {
  id: string;
  title: string;
  state: WorkflowCellState;
}

function workflowCellState(status: SuperNodeStatus): WorkflowCellState {
  if (status === "completed") return "done";
  if (status === "failed") return "failed";
  if (status === "cancelled") return "cancelled";
  if (
    status === "running" ||
    status === "waiting_input" ||
    status === "waiting_permission"
  )
    return "active";
  return "idle";
}







function childCellState(
  status: AgentSession["status"],
): WorkflowCellState | null {
  if (status === "completed") return "done";
  if (status === "failed") return "failed";
  if (status === "cancelled" || status === "interrupted") return "cancelled";
  if (
    status === "running" ||
    status === "stopping" ||
    status === "waiting_input" ||
    status === "waiting_permission"
  )
    return "active";
  if (status === "queued") return "idle";
  return null;
}







function workflowSteps(run: SuperGraph, session: AgentSession): WorkflowStep[] {
  const ownState = childCellState(session.status);
  return run.nodes
    .filter(
      (node) =>
        !node.mapParentId &&
        (node.status !== "archived" || node.childSessionId === session.id),
    )
    .map((node) => ({
      id: node.id,
      title: node.title,
      state:
        node.childSessionId === session.id && ownState
          ? ownState
          : workflowCellState(node.status),
    }));
}






function SubagentElapsed({
  startedAt,
  endedAt,
}: {
  startedAt: string;
  endedAt?: string | null;
}) {
  const start = Date.parse(startedAt);
  if (!Number.isFinite(start)) return null;
  if (endedAt) {
    const end = Date.parse(endedAt);
    if (!Number.isFinite(end) || end <= start) return null;
    return (
      <span className="subagent-task-elapsed">
        {formatRunDuration(end - start)}
      </span>
    );
  }
  return <LiveSubagentElapsed start={start} />;
}

function LiveSubagentElapsed({ start }: { start: number }) {
  const now = useSyncExternalStore(
    subscribeSecond,
    secondSnapshot,
    secondSnapshot,
  );
  if (now <= start) return null;
  return (
    <span className="subagent-task-elapsed" aria-hidden="true">
      {formatRunDuration(now - start)}
    </span>
  );
}





function WorkflowProgress({
  steps,
  zh,
}: {
  steps: WorkflowStep[];
  zh: boolean;
}) {
  const done = steps.filter((step) => step.state === "done").length;
  const running = steps.filter((step) => step.state === "active").length;
  const cancelled = steps.filter(
    (step) => step.state === "cancelled",
  ).length;
  const summary = zh
    ? [
        `${steps.length} 个节点`,
        `${done} 个完成`,
        `${running} 个运行中`,
        ...(cancelled ? [`${cancelled} 个已取消`] : []),
      ]
    : [
        `${steps.length} nodes`,
        `${done} done`,
        `${running} running`,
        ...(cancelled ? [`${cancelled} cancelled`] : []),
      ];
  return (
    <span
      className="subagent-task-progress subagent-task-progress--workflow"
      role="img"
      aria-label={summary.join(zh ? "，" : ", ")}
    >
      {steps.map((step) => (
        <i
          key={step.id}
          data-state={step.state}
          title={step.title}
          aria-hidden="true"
        />
      ))}
    </span>
  );
}

function TaskCardFrame({
  status,
  pending = false,
  children,
}: {
  status: string;
  pending?: boolean;
  children: ReactNode;
}) {
  return (
    <article
      className="subagent-task-card"
      data-task-status={status}
      data-pending={pending ? "true" : undefined}
    >
      {children}
    </article>
  );
}

export function SubSessionCard({ session, onExpand }: Props) {
  const { t, locale } = useLocale();
  const resultId = useId();
  
  
  const { runs: superRuns } = useSuperGraph(session.parentSessionId);
  const workflow = workflowNodeOf(superRuns, session.id);
  const steps = workflow ? workflowSteps(workflow.run, session) : [];
  const runningSteps = steps.filter((step) => step.state === "active").length;
  const title = workflow
    ? workflowCardTitle(workflow.node)
    : subagentTaskTitle(session, locale);
  const role = getSubagentRole(session);
  const name =
    session.sessionMetadata?.subagentName?.trim() || role.name;
  const agentLabel =
    role.name && role.name !== name ? `${name} · ${role.name}` : name;
  const workflowLabel =
    locale === "zh"
      ? `工作流 · ${runningSteps} 运行中 / ${steps.length} 节点`
      : `Workflow · ${runningSteps} running / ${steps.length} nodes`;
  const active = isSubagentActive(session.status);
  const endedAt = active
    ? null
    : session.completedAt ?? session.updatedAt;
  const statusKey = subagentStatusKey(session.status);
  const statusLabel = statusKey ? t(statusKey) : session.status;
  const waiting = isWaitingOnUser(session.status);
  const reason =
    session.status === "failed" ||
    session.status === "interrupted" ||
    session.status === "cancelled"
      ? session.blockedReason?.trim() || session.resultSummary?.trim()
      : null;
  const [expanded, setExpanded] = useState(false);
  
  
  const lastSessionId = useRef(session.id);
  if (lastSessionId.current !== session.id) {
    lastSessionId.current = session.id;
    setExpanded(false);
  }

  return (
    <TaskCardFrame status={session.status}>
      <div className="subagent-task-head">
        <button
          type="button"
          onClick={() => setExpanded((value) => !value)}
          className="subagent-task-toggle"
          aria-expanded={expanded}
          aria-controls={expanded ? resultId : undefined}
        >
          <span className="subagent-task-copy">
            <span className="subagent-task-title" title={title}>
              {title}
            </span>
            <span className="subagent-task-meta">
              <span className="subagent-task-agent">
                {workflow ? workflowLabel : agentLabel}
              </span>
              <span className="subagent-task-state">{statusLabel}</span>
              <SubagentElapsed
                startedAt={session.createdAt}
                endedAt={endedAt}
              />
            </span>
          </span>
          <ChevronRight
            size={14}
            className="subagent-task-chevron"
            aria-hidden="true"
          />
        </button>
      </div>
      <div className="subagent-task-foot">
        {workflow ? (
          <WorkflowProgress steps={steps} zh={locale === "zh"} />
        ) : null}
        <div className="subagent-task-actions">
          {onExpand && (
            <button
              type="button"
              onClick={() => onExpand(session.id)}
              className={
                waiting
                  ? "subagent-task-action subagent-task-open subagent-task-action--attention"
                  : "subagent-task-action subagent-task-open"
              }
              aria-label={
                waiting
                  ? `${t("subSessionHandle")} · ${title}`
                  : `${t("subSessionDetails")} · ${title}`
              }
              title={
                waiting ? t("subSessionHandle") : t("subSessionDetails")
              }
            >
              {waiting ? <span>{t("subSessionHandle")}</span> : null}
              <ArrowUpRight size={12} aria-hidden="true" />
            </button>
          )}
          <SubagentControls
            compact
            sessionId={session.id}
            parentSessionId={session.parentSessionId}
            status={session.status}
            title={title}
          />
        </div>
      </div>
      {reason ? (
        <p
          className="subagent-task-reason"
          data-tone={session.status}
          title={reason}
        >
          {reason}
        </p>
      ) : null}
      {expanded && (
        <div id={resultId} className="subagent-task-body">
          {session.status === "waiting_permission" && (
            <SubSessionApproval
              sessionId={session.id}
              activeRunId={session.activeRunId}
            />
          )}
          {session.status === "waiting_input" && (
            <SubSessionForm
              session={session}
              activeRunId={session.activeRunId}
            />
          )}
          <SubagentInteractionSummary key={session.id} session={session} />
        </div>
      )}
    </TaskCardFrame>
  );
}










export function PendingSubSessionCard({ card }: { card: PendingSubagentCard }) {
  const { t, locale } = useLocale();
  const readableSummary = card.summary?.trim().startsWith("{")
    ? undefined
    : card.summary?.trim();
  const title = card.prompt
    ? subagentTaskTitle({ prompt: card.prompt, profileId: "subagent" }, locale)
    : readableSummary ||
      card.name ||
      (locale === "zh" ? "委派任务" : "Delegated task");
  const name = card.name ?? (locale === "zh" ? "子代理" : "Subagent");
  const statusKey = subagentStatusKey(card.status);
  const statusLabel =
    card.status === "running" || card.status === "queued"
      ? t("subSessionPending")
      : card.status === "completed"
        ? t("subSessionDispatched")
        : statusKey
          ? t(statusKey)
          : card.status;
  const startedAt = card.startedAt ?? "";
  const ticking =
    card.status === "running" ||
    card.status === "queued" ||
    card.status === "stopping" ||
    card.status === "waiting_input" ||
    card.status === "waiting_permission";
  return (
    <TaskCardFrame status={card.status} pending>
      <div className="subagent-task-head" role="status">
        <div className="subagent-task-copy">
          <span className="subagent-task-title" title={title}>
            {title}
          </span>
          <span className="subagent-task-meta">
            <span className="subagent-task-agent">{name}</span>
            <span className="subagent-task-state">{statusLabel}</span>
            {startedAt && ticking ? (
              <SubagentElapsed startedAt={startedAt} />
            ) : null}
          </span>
        </div>
      </div>
    </TaskCardFrame>
  );
}
