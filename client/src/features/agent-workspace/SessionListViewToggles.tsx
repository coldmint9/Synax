import clsx from "clsx";
import { AlignLeft, Layers, List } from "lucide-react";
import { Tooltip } from "@/shared/ui/ui/Tooltip";
import { useLocale } from "../../shared/hooks/useLocale";
import { useShellStore } from "../../shared/state/shellStore";







export function SessionListViewToggles({
  className,
  showCluster = true,
  clusterDisabled = false,
}: {
  className?: string;
  showCluster?: boolean;
  clusterDisabled?: boolean;
}) {
  const { t } = useLocale();
  const displayMode = useShellStore(
    (state) => state.preferences.sessionListDisplayMode,
  );
  const setDisplayMode = useShellStore((state) => state.setSessionListDisplayMode);
  const clusterByIntent = useShellStore(
    (state) => state.preferences.sessionListClusterByIntent,
  );
  const setClusterByIntent = useShellStore(
    (state) => state.setSessionListClusterByIntent,
  );

  return (
    <div
      className={clsx("session-list-display-mode", className)}
      role="group"
      aria-label={t("sessionListDisplayMode")}
    >
      {showCluster && (
        <Tooltip content={t("sessionClusterByIntent")}>
          <button
            type="button"
            className="session-list-display-mode-button"
            aria-pressed={clusterByIntent}
            aria-label={t("sessionClusterByIntent")}
            disabled={clusterDisabled}
            onClick={() => setClusterByIntent(!clusterByIntent)}
          >
            <Layers size={14} aria-hidden="true" />
          </button>
        </Tooltip>
      )}
      <Tooltip content={t("sessionListModeTitle")}>
        <button
          type="button"
          className="session-list-display-mode-button"
          aria-pressed={displayMode === "title"}
          aria-label={t("sessionListModeTitle")}
          onClick={() => setDisplayMode("title")}
        >
          <List size={14} aria-hidden="true" />
        </button>
      </Tooltip>
      <Tooltip content={t("sessionListModePreview")}>
        <button
          type="button"
          className="session-list-display-mode-button"
          aria-pressed={displayMode === "preview"}
          aria-label={t("sessionListModePreview")}
          onClick={() => setDisplayMode("preview")}
        >
          <AlignLeft size={14} aria-hidden="true" />
        </button>
      </Tooltip>
    </div>
  );
}
