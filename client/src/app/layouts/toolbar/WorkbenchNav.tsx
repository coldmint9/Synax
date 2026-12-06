import { useId, useMemo } from "react";
import { Button } from "@/shared/ui/ui/Button";
import { IslandSelection } from "../IslandSelection";
import { useLocale } from "../../../shared/hooks/useLocale";
import { TOOLBAR_NAV_ITEMS } from "./toolbarNavItems";
import { useToolbarRovingFocus } from "./useToolbarRovingFocus";
import { useGitUnpushed } from "./useGitUnpushed";
import { GitUnpushedBadge, gitUnpushedDescription } from "./GitUnpushedBadge";
import type { ActivityPanel } from "../ActivityBar";
import { requestGitSync } from "../../../features/git/gitSyncTarget";

export interface WorkbenchNavProps {
  activePanel: ActivityPanel | null;
  hasProject: boolean;
  
  projectId: string | null;
  
  sessionId?: string | null;
  onPanelToggle: (panel: ActivityPanel) => void;
}

export function WorkbenchNav({
  activePanel,
  hasProject,
  projectId,
  sessionId = null,
  onPanelToggle,
}: WorkbenchNavProps) {
  const { t, locale } = useLocale();
  const items = useMemo(
    () =>
      TOOLBAR_NAV_ITEMS.filter(
        (item) =>
          (hasProject || item.withoutWorkspace !== "hidden"),
      ),
    [hasProject],
  );
  const unpushed = useGitUnpushed(projectId, sessionId);
  const unpushedDescription = gitUnpushedDescription(unpushed, locale);
  const unpushedDescriptionId = useId();
  const { ref, onKeyDown } = useToolbarRovingFocus<HTMLElement>("horizontal");

  return (
    <nav
      ref={ref}
      onKeyDown={onKeyDown}
      aria-label={t("workspaceMainNav")}
      className="wh-tabs"
    >
      <IslandSelection activeKey={activePanel} className="wh-tabs-list">
        {items.map((item) => {
          const Icon = item.icon;
          const label = item.label[locale];
          const selected = activePanel === item.id;
          const git = item.id === "git";
          return (
            <Button
              key={item.id}
              data-island-option={item.id}
              data-toolbar-focus=""
              variant="ghost"
              size="sm"
              disabled={!hasProject && item.withoutWorkspace === "disabled"}
              aria-pressed={selected}
              aria-label={label}
              aria-describedby={git && unpushedDescription ? unpushedDescriptionId : undefined}
              onClick={() => onPanelToggle(item.id)}
              className={`wh-tab wh-tab--${item.id} ${selected ? "bg-primary/10 text-primary" : ""}`}
            >
              <Icon size={15} aria-hidden="true" />
              <span>{label}</span>
              {git ? (
                <GitUnpushedBadge
                  unpushed={unpushed}
                  locale={locale}
                  onOpenSync={
                    projectId
                      ? () =>
                          requestGitSync(
                            sessionId
                              ? {
                                  kind: "session",
                                  projectId,
                                  sessionId,
                                }
                              : { kind: "project", projectId },
                          )
                      : undefined
                  }
                />
              ) : null}
              {git && unpushedDescription ? (
                <span id={unpushedDescriptionId} className="wh-sr-only">
                  {unpushedDescription}
                </span>
              ) : null}
            </Button>
          );
        })}
      </IslandSelection>
    </nav>
  );
}
