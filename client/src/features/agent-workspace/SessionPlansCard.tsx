import { ClipboardList } from "@/shared/ui/icons";
import type { AgentPlanArtifact } from "../../adapters/transport/agentRuntime";
import { useLocale } from "../../shared/hooks/useLocale";
import { openWorkspacePlan } from "./state/sessionWorkspaceStore";
import { WorkspaceSection as WorkspaceCard } from "./WorkspaceSection";
import "./sessionPlansCard.css";

const STATUS_LABELS: Record<AgentPlanArtifact["status"], [string, string]> = {
  draft: ["草稿", "Draft"],
  saved: ["已保存", "Saved"],
  approved: ["已批准", "Approved"],
  superseded: ["已取代", "Superseded"],
};


function revisionTime(iso: string, zh: boolean): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleString(zh ? "zh-CN" : "en-US", {
    month: "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}


export function SessionPlansCard({
  sessionId,
  plans,
  currentRevision,
  storageKey,
}: {
  sessionId: string;
  plans: AgentPlanArtifact[];
  
  currentRevision?: number;
  storageKey?: string;
}) {
  const zh = useLocale().locale === "zh";
  if (plans.length === 0) return null;
  return (
    <WorkspaceCard
      icon={<ClipboardList size={13} />}
      title={zh ? "计划" : "Plans"}
      count={plans.length}
      storageKey={storageKey}
    >
      <ul
        className="ws-plan-list"
        aria-label={zh ? "计划版本" : "Plan revisions"}
      >
        {plans.map((plan) => {
          const current =
            currentRevision !== undefined && plan.revision === currentRevision;
          return (
            <li key={plan.id}>
              <button
                type="button"
                className="ws-plan-row"
                aria-current={current ? "true" : undefined}
                aria-label={`${zh ? "查看计划" : "View plan"} v${plan.revision}: ${plan.title}`}
                onClick={() =>
                  openWorkspacePlan(
                    sessionId,
                    plan.revision,
                    `${zh ? "计划" : "Plan"} v${plan.revision}`,
                  )
                }
              >
                <span className="ws-plan-revision">v{plan.revision}</span>
                <span className="ws-plan-body">
                  <span className="ws-plan-title" title={plan.title}>
                    {plan.title}
                  </span>
                  <span className="ws-plan-meta">
                    {current && (
                      <span
                        className="ws-plan-current"
                        aria-hidden="true"
                        data-current-plan="true"
                      />
                    )}
                    <span>
                      {STATUS_LABELS[plan.status][zh ? 0 : 1]} ·{" "}
                      {revisionTime(plan.updatedAt, zh)}
                    </span>
                  </span>
                </span>
              </button>
            </li>
          );
        })}
      </ul>
    </WorkspaceCard>
  );
}
