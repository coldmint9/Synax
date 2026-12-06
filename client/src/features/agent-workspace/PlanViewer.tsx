import { memo, useCallback, useState, useSyncExternalStore } from "react";
import {
  agentRuntimeApi,
  type AgentPlanArtifact,
} from "../../adapters/transport/agentRuntime";
import { useLocale } from "../../shared/hooks/useLocale";
import { MarkdownRenderer } from "../../shared/ui/markdown/MarkdownRenderer";

const STATUS_LABELS: Record<AgentPlanArtifact["status"], [string, string]> = {
  draft: ["草稿", "Draft"],
  saved: ["已保存", "Saved"],
  approved: ["已批准", "Approved"],
  superseded: ["已取代", "Superseded"],
};

function stamp(iso: string, zh: boolean): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleString(zh ? "zh-CN" : "en-US", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

function bulletSection(title: string, items: string[]): string {
  return items.length > 0
    ? `## ${title}\n\n${items.map((item) => `- ${item}`).join("\n")}`
    : "";
}


function planDocument(plan: AgentPlanArtifact, zh: boolean): string {
  const steps = plan.steps
    .map((step, index) => {
      const lines = [`${index + 1}. **${step.title}**`];
      if (step.description) lines.push(`   ${step.description}`);
      if (step.dependsOn.length > 0)
        lines.push(
          `   - ${zh ? "依赖" : "Depends on"}: ${step.dependsOn.join(", ")}`,
        );
      if (step.expectedFiles.length > 0)
        lines.push(`   - ${zh ? "文件" : "Files"}: ${step.expectedFiles.join(", ")}`);
      return lines.join("\n");
    })
    .join("\n");

  const meta = [
    `v${plan.revision}`,
    STATUS_LABELS[plan.status][zh ? 0 : 1],
    stamp(plan.updatedAt, zh),
  ].filter(Boolean);

  const parts = [
    `# ${plan.title}`,
    meta.join(" · "),
    `## ${zh ? "目标" : "Objective"}\n\n${plan.objective}`,
  ];
  if (steps) parts.push(`## ${zh ? "步骤" : "Steps"}\n\n${steps}`);
  parts.push(
    bulletSection(
      zh ? "验收标准" : "Acceptance criteria",
      plan.acceptanceCriteria,
    ),
    bulletSection(
      zh ? "需人工确认" : "Needs human confirmation",
      plan.humanAcceptanceCriteria ?? [],
    ),
    bulletSection(zh ? "假设" : "Assumptions", plan.assumptions),
    bulletSection(zh ? "风险" : "Risks", plan.risks),
  );
  return parts.filter(Boolean).join("\n\n");
}


export const PlanViewer = memo(function PlanViewer({
  sessionId,
  revision,
}: {
  sessionId: string;
  revision: number;
}) {
  const zh = useLocale().locale === "zh";
  const revisionKey = `${sessionId}\u0000${revision}`;
  const [loaded, setLoaded] = useState<{
    key: string;
    plan: AgentPlanArtifact | null;
    error: string | null;
  }>({ key: revisionKey, plan: null, error: null });

  
  
  const subscribe = useCallback(() => {
    let cancelled = false;
    setLoaded({ key: revisionKey, plan: null, error: null });
    agentRuntimeApi
      .getSessionPlanRevision(sessionId, revision)
      .then((result) => {
        if (!cancelled) setLoaded({ key: revisionKey, plan: result.plan, error: null });
      })
      .catch((cause) => {
        if (!cancelled)
          setLoaded({
            key: revisionKey,
            plan: null,
            error: cause instanceof Error ? cause.message : String(cause),
          });
      });
    return () => {
      cancelled = true;
    };
  }, [revision, revisionKey, sessionId]);
  const state = useSyncExternalStore(subscribe, () => loaded, () => loaded);
  
  
  const settled = state.key === revisionKey;
  const plan = settled ? state.plan : null;
  const error = settled ? state.error : null;

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <div className="code-viewer-body session-workspace-scroll min-h-0 flex-1 overflow-auto">
        {error ? (
          <div className="file-viewer-status file-viewer-status--error" role="alert">
            {error}
          </div>
        ) : !plan ? (
          <div className="file-viewer-status">{zh ? "读取中…" : "Loading…"}</div>
        ) : (
          <article className="file-viewer-markdown mx-auto w-full px-5 py-4">
            <MarkdownRenderer
              content={planDocument(plan, zh)}
              className="feed-prose"
              conversationClass={false}
            />
          </article>
        )}
      </div>
    </div>
  );
});
