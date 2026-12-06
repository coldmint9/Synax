import { RefreshCw } from "@/shared/ui/icons";
import { useState, useSyncExternalStore } from "react";
import { useLocation, useNavigate, useSearchParams } from "react-router-dom";
import { ScrollArea } from "@/shared/ui/ui/Display";
import { Button } from "@/shared/ui/ui/Button";
import {
  Tab,
  TabGroup,
  TabList,
  TabPanel,
  TabPanels,
} from "@/shared/ui/ui/Tabs";
import { useLocale } from "../../shared/hooks/useLocale";
import { useShellStore } from "../../shared/state/shellStore";
import { useMemoryData } from "./useMemoryData";
import { ProfileView } from "./ProfileView";
import { CorrectionList } from "./CorrectionList";
import { BackgroundView } from "./BackgroundView";
import { createBackgroundRoute } from "./backgroundResource";
import "./memory.css";

const BACKGROUND_TAB = 3;

export default function MemoryPage() {
  const [params] = useSearchParams();
  const { key: routeKey } = useLocation();
  const linkedProjectId = params.get("backgroundProjectId") || null;
  return <MemoryRoute key={routeKey} linkedProjectId={linkedProjectId}
    proposalId={linkedProjectId ? params.get("proposalId") : null} />;
}

function MemoryRoute({ linkedProjectId, proposalId }: {
  linkedProjectId: string | null;
  proposalId: string | null;
}) {
  const { t } = useLocale();
  const navigate = useNavigate();
  const [background] = useState(() => createBackgroundRoute(linkedProjectId));
  const resource = useSyncExternalStore(background.subscribe, background.getSnapshot, background.getSnapshot);
  const projectId = useShellStore((state) => state.currentProjectId);
  const projectName = useShellStore(
    (state) =>
      state.projects.find((project) => project.id === state.currentProjectId)
        ?.name ?? null,
  );
  const backgroundProjectId = linkedProjectId || projectId;
  const backgroundProjectName = useShellStore((state) =>
    state.projects.find((project) => project.id === backgroundProjectId)?.name,
  );
  const backgroundProject = backgroundProjectName
    ? `${backgroundProjectName} (${backgroundProjectId})`
    : backgroundProjectId;
  const {
    userProfile,
    projectProfile,
    corrections,
    disabled,
    reload,
    updateEntry,
    removeEntry,
    togglePin,
    settleCorrection,
  } = useMemoryData(projectId);

  return (
    <ScrollArea className="settings-scroll-viewport">
      <div className="settings-scroll-content">
        <div className="memory-page">
          <header className="memory-page__header">
            <h1>{t("memoryPageTitle")}</h1>
            <Button
              size="sm"
              variant="outline"
              iconOnly
              onClick={() => {
                reload();
                background.refresh();
              }}
              aria-label={t("memoryPageRefresh")}
            >
              <RefreshCw size={13} aria-hidden="true" />
            </Button>
          </header>

          {disabled ? (
            <section className="memory-empty">
              <h2>{t("memoryPageDisabledTitle")}</h2>
              <p>{t("memoryPageDisabledBody")}</p>
              <Button
                size="sm"
                variant="secondary"
                onClick={() => navigate("/settings")}
              >
                {t("memoryPageDisabledAction")}
              </Button>
            </section>
          ) : (
            <TabGroup defaultIndex={linkedProjectId ? BACKGROUND_TAB : 0}
              onChange={(index) => background.activate(index === BACKGROUND_TAB)}>
              <TabList aria-label={t("memoryPageViews")} className="memory-tabs">
                <Tab>{t("memoryPageUserProfile")}</Tab>
                <Tab>{t("memoryPageProjectProfile")}</Tab>
                <Tab>{t("memoryPageCorrections")}</Tab>
                <Tab>{t("memoryBackgroundTitle")}</Tab>
              </TabList>
              <TabPanels className="memory-panels">
                <TabPanel className="memory-panel">
                  <ProfileView
                    scope="user"
                    state={userProfile}
                    onSave={updateEntry}
                    onDelete={removeEntry}
                    onPin={togglePin}
                    onRetry={reload}
                  />
                </TabPanel>
                <TabPanel className="memory-panel">
                  <ProfileView
                    scope="project"
                    state={projectProfile}
                    projectName={projectName}
                    onSave={updateEntry}
                    onDelete={removeEntry}
                    onPin={togglePin}
                    onRetry={reload}
                  />
                </TabPanel>
                <TabPanel className="memory-panel">
                  <CorrectionList
                    state={corrections}
                    onSettle={settleCorrection}
                    onDelete={removeEntry}
                    onRetry={reload}
                  />
                </TabPanel>
                <TabPanel className="memory-panel">
                  {linkedProjectId && (
                    <Button size="sm" variant="ghost" className="mb-3"
                      onClick={() => navigate("/memory", { replace: true })}>
                      {t("memoryBackgroundCurrentWorkspace")}
                    </Button>
                  )}
                  {backgroundProjectId && backgroundProject && resource?.projectId === backgroundProjectId ? (
                    <BackgroundView
                      key={backgroundProjectId}
                      projectId={backgroundProjectId}
                      project={backgroundProject}
                      proposalId={proposalId}
                      resource={resource.result}
                      onReload={() => background.refresh(backgroundProjectId)}
                    />
                  ) : <p className="memory-note" role={backgroundProjectId ? "status" : undefined}>
                    {t(backgroundProjectId ? "memoryPageLoading" : "memoryBackgroundNoProject")}
                  </p>}
                </TabPanel>
              </TabPanels>
            </TabGroup>
          )}
        </div>
      </div>
    </ScrollArea>
  );
}
