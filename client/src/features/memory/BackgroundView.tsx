import { Suspense, use, useState, type Dispatch, type SetStateAction } from "react";
import { Link } from "react-router-dom";
import type { BackgroundEntry } from "../../../../packages/memory/src/background-contracts";
import { Button } from "@/shared/ui/ui/Button";
import { Tab, TabGroup, TabList, TabPanel, TabPanels } from "@/shared/ui/ui/Tabs";
import { memoryApi } from "../../adapters/transport/memory";
import { useLocale } from "../../shared/hooks/useLocale";
import { BackgroundDialogFrame, BackgroundEntryDetail, BackgroundEntryEditor, BackgroundProposalDialog } from "./BackgroundDialog";
import { type BackgroundSnapshot } from "./backgroundResource";

type Selection =
  | { kind: "create" }
  | { kind: "entry"; resource: Promise<BackgroundEntry | null> }
  | { kind: "proposal"; id: string };

async function loadEntry(projectId: string, entryId: string) {
  try {
    const result = await memoryApi.background.entry({ projectId, entryId });
    if (result.enabled && result.value.entry.projectId === projectId && result.value.entry.id === entryId) {
      return result.value.entry;
    }
    return null;
  } catch {
    return null;
  }
}

interface BackgroundViewProps {
  projectId: string;
  project: string;
  proposalId: string | null;
  resource: Promise<BackgroundSnapshot>;
  onReload: () => void;
}

export function BackgroundView({ projectId, project, proposalId, resource, onReload }: BackgroundViewProps) {
  const { t } = useLocale();
  const [activeTab, setActiveTab] = useState(proposalId ? 1 : 0);
  const [selection, setSelection] = useState<Selection | null>(
    proposalId ? { kind: "proposal", id: proposalId } : null,
  );

  return (
    <section aria-label={t("memoryBackgroundTitle")}>
      <p className="memory-scope">{t("memoryBackgroundProject", { project })}</p>
      <Suspense fallback={<p className="memory-note" role="status">{t("memoryPageLoading")}</p>}>
        <BackgroundCatalog
          resource={resource}
          projectId={projectId}
          project={project}
          activeTab={activeTab}
          onTabChange={setActiveTab}
          selection={selection}
          onSelect={setSelection}
          onReload={onReload}
        />
      </Suspense>
    </section>
  );
}

function BackgroundCatalog({ resource, projectId, project, activeTab, onTabChange, selection, onSelect, onReload }: {
  resource: Promise<BackgroundSnapshot>;
  projectId: string;
  project: string;
  activeTab: number;
  onTabChange: (index: number) => void;
  selection: Selection | null;
  onSelect: Dispatch<SetStateAction<Selection | null>>;
  onReload: () => void;
}) {
  const { t } = useLocale();
  const snapshot = use(resource);
  if (snapshot.kind === "disabled") {
    return (
      <section className="memory-empty">
        <h2>{t("memoryBackgroundDisabled")}</h2>
        <Link className="underline" to="/settings">{t("memoryPageDisabledAction")}</Link>
      </section>
    );
  }
  if (snapshot.kind === "error") {
    return <div className="memory-alert" role="alert">
      {t("memoryPageLoadFailed")}
      <Button size="sm" onClick={onReload}>{t("memoryPageRetry")}</Button>
    </div>;
  }

  const proposal = selection?.kind === "proposal" ? snapshot.proposals.find((item) => item.id === selection.id) : null;
  const close = () => onSelect((previous) => previous === selection ? null : previous);
  const props = { projectId, project, onClose: close, onSaved: onReload };
  const change = proposal?.change;
  const target = change && change.kind !== "create"
    ? snapshot.entries.find((entry) => entry.id === change.entryId && entry.revision === change.expectedRevision)
    : undefined;

  return (
    <>
      <TabGroup selectedIndex={activeTab} onChange={onTabChange}>
        <TabList className="memory-tabs" aria-label={t("memoryBackgroundTitle")}>
          <Tab>{t("memoryBackgroundPublished")}</Tab>
          <Tab>{t("memoryBackgroundPending")}</Tab>
        </TabList>
        <TabPanels>
          <TabPanel className="memory-panel">
            <div className="memory-background__toolbar">
              <Button size="sm" variant="primary" onClick={() => onSelect({ kind: "create" })}>
                {t("memoryBackgroundPublish")}
              </Button>
            </div>
            {snapshot.entries.length === 0 && <p className="memory-note">{t("memoryBackgroundNoEntries")}</p>}
            <ul className="memory-list">
              {snapshot.entries.map((entry) => (
                <li className="memory-entry" key={entry.id}>
                  <div className="memory-entry__head">
                    <h2 className="memory-entry__title">{entry.title}</h2>
                    <Button size="sm" onClick={() => onSelect({
                      kind: "entry", resource: loadEntry(projectId, entry.id),
                    })} aria-label={t("memoryBackgroundReadTitle", { title: entry.title })}>
                      {t("memoryBackgroundRead")}
                    </Button>
                  </div>
                  <p className="memory-entry__content">{entry.gist}</p>
                  <p className="memory-note">
                    <code>{entry.id}</code> · {t("memoryBackgroundRevision", { revision: entry.revision })}
                    {entry.reviewAfter && <> · <span>{t(entry.needsReview ? "memoryBackgroundOverdue" : "memoryBackgroundReviewOn", { date: entry.reviewAfter })}</span></>}
                  </p>
                </li>
              ))}
            </ul>
          </TabPanel>
          <TabPanel className="memory-panel">
            {snapshot.proposals.length === 0 && <p className="memory-note">{t("memoryBackgroundNoProposals")}</p>}
            <ul className="memory-list">
              {snapshot.proposals.map((item) => {
                const change = item.change;
                const title = change.kind === "remove" ? change.entryId : change.content.title;
                const label = t(change.kind === "create" ? "memoryBackgroundProposedPublish"
                  : change.kind === "update" ? "memoryBackgroundProposedEdit" : "memoryBackgroundProposedWithdraw");
                return (
                  <li className="memory-entry" key={item.id}>
                    <div className="memory-entry__head">
                      <h2 className="memory-entry__title">{title}</h2>
                      <Button size="sm" onClick={() => onSelect({ kind: "proposal", id: item.id })}
                        aria-label={t("memoryBackgroundReviewTitle", { title })}>
                        {t("memoryBackgroundReview")}
                      </Button>
                    </div>
                    <p className="memory-note">{label} · {item.source.agentId}</p>
                  </li>
                );
              })}
            </ul>
          </TabPanel>
        </TabPanels>
      </TabGroup>
      {selection?.kind === "create" && <BackgroundEntryEditor {...props} />}
      {selection?.kind === "entry" && (
        <Suspense fallback={<BackgroundDialogFrame {...props} title={t("memoryBackgroundRead")}>
          <p className="memory-note" role="status">{t("memoryPageLoading")}</p>
        </BackgroundDialogFrame>}>
          <BackgroundEntryDetail {...props} resource={selection.resource} />
        </Suspense>
      )}
      {proposal && <BackgroundProposalDialog key={proposal.id} {...props} proposal={proposal} targetTitle={target?.title} />}
      {selection?.kind === "proposal" && !proposal && (
        <BackgroundDialogFrame {...props} title={t("memoryBackgroundReview")}>
          <p role="status">{t("memoryBackgroundProposalUnavailable")}</p>
        </BackgroundDialogFrame>
      )}
    </>
  );
}
