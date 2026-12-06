import { useCallback, useRef } from "react";
import { useNavigate } from "react-router-dom";
import type { AgentSession } from "../../adapters/transport/agentRuntime";
import { useLocale } from "../../shared/hooks/useLocale";
import { useNotificationStore } from "../../shared/state/notificationStore";
import type { SessionListView } from "./sessionBuckets";
import { sessionsPath, workflowSessionsPath } from "./sessionRoutes";
import { clearSessionLastVisit, loadSessionLastVisit } from "./sessionLastVisit";
import { useAgentSessionStore } from "./state/agentSessionStore";


export type SessionArchiveTarget = Pick<AgentSession, "id" | "projectId">;

interface Options {
  listView: SessionListView;
  
  onArchived?: (archivedIds: string[]) => void;
}










export function useSessionArchive({ listView, onArchived }: Options) {
  const navigate = useNavigate();
  const { t } = useLocale();
  const deleteSession = useAgentSessionStore((state) => state.deleteSession);
  const pending = useRef(new Set<string>());

  return useCallback(
    async (target: SessionArchiveTarget) => {
      if (pending.current.has(target.id)) return;
      pending.current.add(target.id);
      try {
        const archivedIds = await deleteSession(target.id, () =>
          navigate("/settings?section=archive"),
        );
        const last = loadSessionLastVisit(target.projectId);
        if (last?.kind === "session" && archivedIds.includes(last.sessionId)) {
          clearSessionLastVisit(target.projectId);
        }
        const selected = new URLSearchParams(window.location.search).get(
          "session",
        );
        if (selected && archivedIds.includes(selected)) {
          navigate(
            listView === "workflow"
              ? workflowSessionsPath(target.projectId)
              : sessionsPath(target.projectId),
          );
        }
        onArchived?.(archivedIds);
      } catch (err) {
        useNotificationStore
          .getState()
          .push({ type: "error", message: t("sessionDeleteFailed") });
        console.error("[ArchiveSession]", err);
      } finally {
        pending.current.delete(target.id);
      }
    },
    [deleteSession, listView, navigate, onArchived, t],
  );
}
