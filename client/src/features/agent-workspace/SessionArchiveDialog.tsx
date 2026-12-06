import { useCallback, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { Archive, Search } from "@/shared/ui/icons";
import { Button } from "@/shared/ui/ui/Button";
import {
  Dialog,
  DialogBody,
  DialogCloseButton,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogIcon,
  DialogTitle,
} from "@/shared/ui/ui/Dialog";
import { Progress } from "@/shared/ui/ui/Progress";
import {
  agentRuntimeApi,
  type InactiveArchiveCandidate,
} from "../../adapters/transport/agentRuntime";
import { useLocale } from "../../shared/hooks/useLocale";
import { useNotificationStore } from "../../shared/state/notificationStore";
import { getSessionDisplayTitle } from "./useSessionDisplayTitle";
import {
  ARCHIVE_RANGE_PRESETS,
  archiveRangeBounds,
  filterArchiveCandidates,
  isPresetArchiveRange,
  presetArchiveRange,
  type ArchiveDateRange,
} from "./inactiveSessionArchive";

interface Props {
  open: boolean;
  projectId: string;
  onClose: () => void;
  
  onArchived: (sessionIds: string[]) => void;
}





const ARCHIVE_SUBSCRIPTION_SNAPSHOT = 0;
function archiveSubscriptionSnapshot(): number {
  return ARCHIVE_SUBSCRIPTION_SNAPSHOT;
}
const noopRelease = () => {};

function formatArchiveDay(iso: string, locale: "zh" | "en"): string {
  const date = new Date(iso);
  if (!Number.isFinite(date.getTime())) return "";
  return new Intl.DateTimeFormat(locale === "zh" ? "zh-CN" : "en-US", {
    ...(date.getFullYear() === new Date().getFullYear()
      ? {}
      : { year: "numeric" as const }),
    month: "short",
    day: "numeric",
  }).format(date);
}





export function SessionArchiveDialog({ open, projectId, onClose, onArchived }: Props) {
  const { locale, t } = useLocale();
  const [candidates, setCandidates] = useState<InactiveArchiveCandidate[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const [range, setRange] = useState<ArchiveDateRange>(() => presetArchiveRange(7));
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [outcome, setOutcome] = useState<{ failed: number; skipped: number } | null>(null);
  const mounted = useRef(true);
  
  
  
  const subscribeMounted = useCallback(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  useSyncExternalStore(
    subscribeMounted,
    archiveSubscriptionSnapshot,
    archiveSubscriptionSnapshot,
  );

  const titleOf = (candidate: InactiveArchiveCandidate) =>
    getSessionDisplayTitle(candidate.session, "", locale);

  const subscribeCandidates = useCallback(() => {
    if (!open) return noopRelease;
    let cancelled = false;
    setCandidates(null);
    setLoadError(null);
    setQuery("");
    setRange(presetArchiveRange(7));
    setSelected(new Set());
    setProgress(null);
    setOutcome(null);
    agentRuntimeApi
      .listInactiveArchiveCandidates(projectId)
      .then((response) => {
        if (!cancelled) setCandidates(response.items);
      })
      .catch((error: unknown) => {
        if (!cancelled)
          setLoadError(error instanceof Error ? error.message : String(error));
      });
    return () => {
      cancelled = true;
    };
  }, [open, projectId, reloadKey]);
  useSyncExternalStore(
    subscribeCandidates,
    archiveSubscriptionSnapshot,
    archiveSubscriptionSnapshot,
  );

  const visible = useMemo(() => {
    if (!candidates) return [];
    return filterArchiveCandidates(candidates, { range, query, titleOf });
    
  }, [candidates, range, query, locale]);

  
  
  const [selectionInputs, setSelectionInputs] = useState<{
    candidates: InactiveArchiveCandidate[] | null;
    from: string;
    to: string;
    query: string;
    locale: string;
  } | null>(null);
  if (
    candidates &&
    (selectionInputs === null ||
      selectionInputs.candidates !== candidates ||
      selectionInputs.from !== range.from ||
      selectionInputs.to !== range.to ||
      selectionInputs.query !== query ||
      selectionInputs.locale !== locale)
  ) {
    setSelectionInputs({
      candidates,
      from: range.from,
      to: range.to,
      query,
      locale,
    });
    setSelected(new Set(visible.map((candidate) => candidate.session.id)));
  }

  const selectedIds = useMemo(
    () => visible.filter((candidate) => selected.has(candidate.session.id)).map((candidate) => candidate.session.id),
    [visible, selected],
  );
  const allSelected = visible.length > 0 && selectedIds.length === visible.length;

  const confirm = async () => {
    if (!selectedIds.length || busy) return;
    const targets = [...selectedIds];
    const { before, after } = archiveRangeBounds(range);
    setBusy(true);
    setOutcome(null);
    setProgress({ done: 0, total: targets.length });
    const archived: string[] = [];
    const failed: string[] = [];
    let skipped = 0;
    let done = 0;
    for (const id of targets) {
      try {
        const result = await agentRuntimeApi.clearInactiveSessions(projectId, {
          before,
          after,
          sessionIds: [id],
        });
        if (result.archivedCount > 0) {
          archived.push(...result.archivedSessionIds);
          if (mounted.current)
            setCandidates((previous) =>
              previous ? previous.filter((candidate) => candidate.session.id !== id) : previous,
            );
        } else {
          
          skipped += 1;
        }
      } catch {
        failed.push(id);
      }
      done += 1;
      if (mounted.current) setProgress({ done, total: targets.length });
    }
    if (!mounted.current) return;
    setBusy(false);
    onArchived(archived);
    if (failed.length) {
      setOutcome({ failed: failed.length, skipped });
      useNotificationStore.getState().push({
        type: "warning",
        message: t("sessionArchivePartial", { count: failed.length }),
      });
      return;
    }
    if (skipped) {
      setOutcome({ failed: 0, skipped });
      return;
    }
    useNotificationStore.getState().push({
      type: "success",
      message: t("sessionArchiveDone", { count: targets.length }),
    });
    onClose();
  };

  const changeRange = (patch: Partial<ArchiveDateRange>) => {
    setRange((previous) => ({ ...previous, ...patch }));
  };

  return (
    <Dialog open={open} onClose={onClose} dismissible={!busy}>
      <DialogContent size="md">
          <DialogHeader>
            <DialogIcon>
              <Archive size={18} />
            </DialogIcon>
            <DialogTitle>{t("sessionArchiveTitle")}</DialogTitle>
            <DialogCloseButton
              aria-label={t("sessionArchiveClose")}
              onClick={onClose}
              disabled={busy}
            />
          </DialogHeader>

          <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label={t("sessionArchiveRangeLabel")}>
            {ARCHIVE_RANGE_PRESETS.map((days) => {
              const active = isPresetArchiveRange(range, days);
              return (
                <Button
                  key={days}
                  size="xs"
                  variant={active ? "secondary" : "ghost"}
                  aria-pressed={active}
                  disabled={busy}
                  onClick={() => setRange(presetArchiveRange(days))}
                >
                  {t("sessionArchivePresetDays", { count: days })}
                </Button>
              );
            })}
            <div className="ms-auto flex items-center gap-1.5 text-xs text-muted-foreground">
              <label className="flex items-center gap-1">
                {t("sessionArchiveRangeFrom")}
                <input
                  type="date"
                  value={range.from}
                  max={range.to || undefined}
                  disabled={busy}
                  aria-label={t("sessionArchiveRangeFrom")}
                  onChange={(event) => changeRange({ from: event.target.value })}
                  className="rounded-md border border-border bg-background px-1.5 py-1 text-xs text-foreground"
                />
              </label>
              <label className="flex items-center gap-1">
                {t("sessionArchiveRangeTo")}
                <input
                  type="date"
                  value={range.to}
                  min={range.from || undefined}
                  disabled={busy}
                  aria-label={t("sessionArchiveRangeTo")}
                  onChange={(event) => changeRange({ to: event.target.value })}
                  className="rounded-md border border-border bg-background px-1.5 py-1 text-xs text-foreground"
                />
              </label>
            </div>
          </div>

          <div className="relative">
            <Search
              size={13}
              className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-muted-foreground/60"
            />
            <input
              type="text"
              value={query}
              disabled={busy}
              onChange={(event) => setQuery(event.target.value)}
              maxLength={120}
              aria-label={t("sessionArchiveFilter")}
              placeholder={t("sessionArchiveFilter")}
              className="h-8 w-full rounded-md border border-border bg-background pl-7 pr-2.5 text-xs text-foreground placeholder:text-muted-foreground/50"
            />
          </div>

          <div className="flex items-center justify-between gap-2">
            <label className="flex items-center gap-2 text-xs text-foreground">
              <input
                ref={(node) => {
                  
                  
                  if (node)
                    node.indeterminate =
                      selectedIds.length > 0 && !allSelected;
                }}
                type="checkbox"
                checked={allSelected}
                disabled={busy || visible.length === 0}
                onChange={() =>
                  setSelected(
                    allSelected
                      ? new Set()
                      : new Set(visible.map((candidate) => candidate.session.id)),
                  )
                }
              />
              {t("sessionArchiveSelectAll")}
            </label>
            <span className="text-xs text-muted-foreground" aria-live="polite">
              {t("sessionArchiveSelectedCount", {
                selected: selectedIds.length,
                total: visible.length,
              })}
            </span>
          </div>

          <DialogBody className="max-h-[42dvh] rounded-lg border border-border/50">
            {loadError ? (
              <div className="flex flex-col items-start gap-2 p-3 text-xs">
                <p role="alert" className="text-danger">{t("sessionArchiveLoadFailed")}</p>
                <Button size="xs" variant="secondary" onClick={() => setReloadKey((key) => key + 1)}>
                  {t("sessionArchiveRetry")}
                </Button>
              </div>
            ) : !candidates ? (
              <p className="p-3 text-xs text-muted-foreground">{t("sessionArchiveLoading")}</p>
            ) : visible.length === 0 ? (
              <p className="p-3 text-xs text-muted-foreground">{t("sessionArchiveEmpty")}</p>
            ) : (
              <ul className="divide-y divide-border/40">
                {visible.map((candidate) => (
                  <li key={candidate.session.id}>
                    <label className="flex cursor-pointer items-center gap-2 px-2.5 py-2 hover:bg-secondary/40">
                      <input
                        type="checkbox"
                        checked={selected.has(candidate.session.id)}
                        disabled={busy}
                        onChange={(event) => {
                          const id = candidate.session.id;
                          setSelected((previous) => {
                            const next = new Set(previous);
                            if (event.target.checked) next.add(id);
                            else next.delete(id);
                            return next;
                          });
                        }}
                      />
                      <span className="min-w-0 flex-1 truncate text-xs text-foreground">
                        {titleOf(candidate)}
                      </span>
                      {candidate.subtreeSize > 1 ? (
                        <span className="shrink-0 text-[10px] text-muted-foreground">
                          {t("sessionArchiveSubtree", { count: candidate.subtreeSize - 1 })}
                        </span>
                      ) : null}
                      <time
                        dateTime={candidate.lastActivityAt}
                        className="shrink-0 text-[10px] text-muted-foreground/80"
                      >
                        {formatArchiveDay(candidate.lastActivityAt, locale)}
                      </time>
                    </label>
                  </li>
                ))}
              </ul>
            )}
          </DialogBody>

          {busy && progress ? (
            <div className="space-y-1.5">
              <Progress
                value={progress.done}
                max={progress.total}
                aria-label={t("sessionArchiveProgress", progress)}
              />
              <p className="text-xs text-muted-foreground" aria-live="polite">
                {t("sessionArchiveProgress", progress)}
              </p>
            </div>
          ) : outcome ? (
            <p className="text-xs text-muted-foreground" aria-live="polite">
              {[
                outcome.failed
                  ? t("sessionArchivePartial", { count: outcome.failed })
                  : null,
                outcome.skipped
                  ? t("sessionArchiveSkipped", { count: outcome.skipped })
                  : null,
              ]
                .filter(Boolean)
                .join(" · ")}
            </p>
          ) : null}

          <DialogFooter>
            <p className="me-auto text-[11px] text-muted-foreground">
              {t("sessionArchiveRestoreHint")}
            </p>
            <Button variant="ghost" onClick={onClose} disabled={busy}>
              {t("commonCancel")}
            </Button>
            <Button
              variant="primary"
              onClick={() => void confirm()}
              disabled={busy || selectedIds.length === 0}
              pending={busy}
            >
              {t("sessionArchiveConfirm", { count: selectedIds.length })}
            </Button>
          </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
