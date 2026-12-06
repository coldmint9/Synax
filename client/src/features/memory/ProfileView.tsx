import { useState } from "react";
import { Pencil, Pin, PinOff, RefreshCw, Trash2 } from "@/shared/ui/icons";
import { Badge, Spinner } from "@/shared/ui/ui/Display";
import { Button } from "@/shared/ui/ui/Button";
import { useLocale } from "../../shared/hooks/useLocale";
import type { I18nKey } from "../../shared/lib/i18n";
import type {
  MemoryOriginSource,
  MemoryPatch,
  MemoryRecord,
  MemoryScope,
} from "../../adapters/transport/memory";
import { MemoryDeleteDialog } from "./MemoryDeleteDialog";
import { MemoryEntryDialog } from "./MemoryEntryDialog";
import { ReferenceList } from "./ReferenceList";
import type { ProfileState } from "./types";

const ORIGIN_LABEL: Record<MemoryOriginSource, I18nKey> = {
  agent: "memoryPageOriginAgent",
  user: "memoryPageOriginUser",
  distilled: "memoryPageOriginDistilled",
};







export function ProfileView({
  scope,
  state,
  projectName,
  onSave,
  onDelete,
  onPin,
  onRetry,
}: {
  scope: MemoryScope;
  state: ProfileState;
  projectName?: string | null;
  onSave: (id: string, patch: MemoryPatch) => Promise<void>;
  onDelete: (id: string) => Promise<void>;
  onPin: (record: MemoryRecord) => Promise<void>;
  onRetry: () => void;
}) {
  const { t } = useLocale();
  const [editing, setEditing] = useState<MemoryRecord | null>(null);
  const [deleting, setDeleting] = useState<MemoryRecord | null>(null);
  const [pendingId, setPendingId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  if (state.status === "loading") {
    return (
      <p className="memory-note">
        <Spinner size="sm" aria-label={t("memoryPageLoading")} />
        {t("memoryPageLoading")}
      </p>
    );
  }

  if (state.status === "no-project") {
    return <p className="memory-note">{t("memoryPageNoProject")}</p>;
  }

  if (state.status === "error") {
    return (
      <div className="memory-alert" role="alert">
        <span>
          {t("memoryPageLoadFailed")}
          {state.error ? `: ${state.error}` : ""}
        </span>
        <Button size="xs" variant="outline" onClick={onRetry}>
          <RefreshCw size={12} aria-hidden="true" />
          {t("memoryPageRetry")}
        </Button>
      </div>
    );
  }

  if (state.status === "disabled") {
    return <p className="memory-note">{t("memoryPageDisabledBody")}</p>;
  }

  const pin = async (record: MemoryRecord) => {
    setPendingId(record.id);
    setActionError(null);
    try {
      await onPin(record);
    } catch (cause) {
      setActionError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setPendingId(null);
    }
  };

  return (
    <>
      {scope === "project" && projectName && (
        <p className="memory-scope">
          {t("memoryPageScopeProject")} · {projectName}
        </p>
      )}
      {actionError && (
        <p className="memory-form__error" role="alert">
          {actionError}
        </p>
      )}
      {state.entries.length === 0 ? (
        <p className="memory-note">{t("memoryPageEmptyProfile")}</p>
      ) : (
        <ul className="memory-list">
          {state.entries.map((entry) => (
            <li className="memory-entry" key={entry.id}>
              <div className="memory-entry__head">
                <h2 className="memory-entry__title">{entry.title}</h2>
                <div className="memory-entry__badges">
                  <Badge size="sm" tone="accent">
                    {t(ORIGIN_LABEL[entry.origin.source])}
                  </Badge>
                  {entry.pinned && (
                    <Badge size="sm" tone="warning">
                      {t("memoryPagePinned")}
                    </Badge>
                  )}
                  {entry.facet && <Badge size="sm">{entry.facet}</Badge>}
                  <Badge size="sm">
                    {t("memoryPageConfidence")}{" "}
                    {Math.round(entry.confidence * 100)}%
                  </Badge>
                </div>
              </div>
              <p className="memory-entry__content">{entry.content}</p>
              {entry.tags.length > 0 && (
                <ul className="memory-entry__tags">
                  {entry.tags.map((tag) => (
                    <li key={tag}>{tag}</li>
                  ))}
                </ul>
              )}
              <ReferenceList
                label={t("memoryPageEvidence")}
                emptyLabel={t("memoryPageNoEvidence")}
                references={entry.origin}
              />
              <div className="memory-entry__actions">
                <Button
                  size="xs"
                  variant="ghost"
                  onClick={() => setEditing(entry)}
                  aria-label={`${t("memoryPageEdit")} ${entry.title}`}
                >
                  <Pencil size={12} aria-hidden="true" />
                  {t("memoryPageEdit")}
                </Button>
                <Button
                  size="xs"
                  variant="ghost"
                  aria-pressed={entry.pinned === true}
                  pending={pendingId === entry.id}
                  onClick={() => void pin(entry)}
                  aria-label={`${entry.pinned ? t("memoryPageUnpin") : t("memoryPagePin")} ${entry.title}`}
                >
                  {entry.pinned ? (
                    <PinOff size={12} aria-hidden="true" />
                  ) : (
                    <Pin size={12} aria-hidden="true" />
                  )}
                  {entry.pinned ? t("memoryPageUnpin") : t("memoryPagePin")}
                </Button>
                <Button
                  size="xs"
                  variant="danger-soft"
                  onClick={() => setDeleting(entry)}
                  aria-label={`${t("memoryPageDelete")} ${entry.title}`}
                >
                  <Trash2 size={12} aria-hidden="true" />
                  {t("memoryPageDelete")}
                </Button>
              </div>
            </li>
          ))}
        </ul>
      )}

      {editing && (
        <MemoryEntryDialog
          key={editing.id}
          entry={editing}
          onClose={() => setEditing(null)}
          onSave={(patch) => onSave(editing.id, patch)}
        />
      )}
      {deleting && (
        <MemoryDeleteDialog
          open
          title={t("memoryPageDeleteTitle")}
          body={t("memoryPageDeleteBody")}
          onClose={() => setDeleting(null)}
          onConfirm={() => onDelete(deleting.id)}
        />
      )}
    </>
  );
}
