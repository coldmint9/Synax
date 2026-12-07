import { useRef, useState } from "react";
import { Archive } from "@/shared/ui/icons";
import { Square } from "lucide-react";
import type { AgentSessionStatus } from "../../adapters/transport/agentRuntime";
import { useLocale } from "../../shared/hooks/useLocale";
import { useAgentSessionStore } from "./state/agentSessionStore";
import { useNavigate } from "react-router-dom";
import { refreshWorkspace } from "./workspaceRefresh";

interface Props {
  sessionId: string;
  parentSessionId: string | null;
  status: AgentSessionStatus;
  title: string;
  
  compact?: boolean;
  onStopped?: () => void;
  onDestroyed?: () => void;
}

export function SubagentControls({
  sessionId,
  parentSessionId,
  status,
  title,
  compact = false,
  onStopped,
  onDestroyed,
}: Props) {
  const { t } = useLocale();
  const navigate = useNavigate();
  const [pending, setPending] = useState<"stop" | "destroy" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [stopped, setStopped] = useState(false);
  const [destroyed, setDestroyed] = useState(false);
  
  
  const attemptKey = `${sessionId}\u0000${status}`;
  const lastAttemptKey = useRef(attemptKey);
  if (lastAttemptKey.current !== attemptKey) {
    lastAttemptKey.current = attemptKey;
    setStopped(false);
  }
  const active =
    !stopped &&
    ["queued", "running", "waiting_permission", "waiting_input"].includes(
      status,
    );
  const execute = async (action: "stop" | "destroy") => {
    if (pending) return;
    if (action === "stop") {
      setStopped(true);
      onStopped?.();
    } else setPending(action);
    setError(null);
    try {
      const store = useAgentSessionStore.getState();
      if (action === "stop") {
        await store.cancelSessionRun(sessionId);
      } else {
        await store.deleteSession(sessionId, () => navigate("/settings?section=archive"));
        setDestroyed(true);
        onDestroyed?.();
      }
      if (parentSessionId) {
        refreshWorkspace(parentSessionId);
        void store.fetchChildSessions(parentSessionId);
      }
    } catch (err) {
      if (action === "stop") setStopped(false);
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setPending(null);
    }
  };
  if (destroyed) return null;
  const actionClass = compact ? "subagent-task-action" : "bui-task-open";
  return (
    <div className={compact ? "subagent-controls" : "flex shrink-0 flex-col items-end gap-1"}>
      <div className={compact ? "subagent-controls-row" : "flex items-center gap-1"}>
        {active && (
          <button
            type="button"
            className={actionClass}
            disabled={pending !== null}
            aria-label={
              compact ? `${t("subSessionStop")} · ${title}` : t("subSessionStop")
            }
            title={compact ? t("subSessionStop") : undefined}
            onClick={() => void execute("stop")}
          >
            <Square size={compact ? 12 : 11} aria-hidden="true" />
            {compact ? null : t("subSessionStop")}
          </button>
        )}
        <button
          type="button"
          className={actionClass}
          data-danger={compact ? "true" : undefined}
          disabled={pending !== null || status === "stopping"}
          aria-label={
            compact
              ? `${t("subSessionDestroy")} · ${title}`
              : t("subSessionDestroy")
          }
          title={t("subSessionDestroy")}
          onClick={() => void execute("destroy")}
        >
          <Archive size={compact ? 12 : 11} aria-hidden="true" />
        </button>
      </div>
      {error && (
        <span role="alert" className="max-w-64 text-[11px] text-danger">
          {error}
        </span>
      )}
    </div>
  );
}
