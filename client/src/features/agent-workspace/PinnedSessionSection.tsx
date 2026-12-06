import { Pin } from "lucide-react";
import { useMemo } from "react";
import type { AgentSession } from "../../adapters/transport/agentRuntime";
import { useLocale } from "../../shared/hooks/useLocale";
import type { ProjectSummary } from "../../shared/state/shellStore";
import type { SessionAction, SessionActionTarget } from "./SessionActionsDialog";
import { SessionSeatSection } from "./SessionSeatSection";
import type { SessionListView } from "./sessionBuckets";
import { usePinnedSessions } from "./usePinnedSessions";


const PINNED_SEAT_KEY = "synax-pinned-seat-collapsed";

interface Props {
  projects: readonly ProjectSummary[];
  listView: SessionListView;
  selectedId: string | null;
  onSelect: (session: AgentSession) => void;
  
  onSessionAction?: (kind: SessionAction, session: SessionActionTarget) => void;
  
  onArchive?: (session: AgentSession) => void;
}







export function PinnedSessionSection({
  projects,
  listView,
  selectedId,
  onSelect,
  onSessionAction,
  onArchive,
}: Props) {
  const { locale } = useLocale();
  const projectIds = useMemo(
    () => projects.map((project) => project.id),
    [projects],
  );
  const { sessions, unpin } = usePinnedSessions(projectIds, listView);

  return (
    <SessionSeatSection
      label={locale === "zh" ? "置顶" : "Pinned"}
      icon={<Pin size={12} aria-hidden="true" />}
      storageKey={PINNED_SEAT_KEY}
      className="workspace-sidebar__pinned"
      sessions={sessions}
      selectedId={selectedId}
      onSelect={onSelect}
      onTogglePin={(session) => void unpin(session.id)}
      onSessionAction={onSessionAction}
      onArchive={onArchive}
    />
  );
}
