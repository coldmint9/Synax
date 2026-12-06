import { Dialog, DialogContent, DialogHeader, DialogIcon, DialogTitle, DialogBody, DialogFooter } from "@/shared/ui/ui/Dialog";
import { Button } from "@/shared/ui/ui/Button";
import { Switch } from "@/shared/ui/ui/Toggle";
import { Archive, Trash2 } from "@/shared/ui/icons";
import { ArchiveRestore } from "lucide-react";
import { useCallback, useMemo, useRef, useState } from "react";
import { useLocale } from "../../../shared/hooks/useLocale";
import {
  agentRuntimeApi,
  type SessionArchiveItem,
} from "../../../adapters/transport/agentRuntime";
import type {
  GlobalConfig,
  UpdateGlobalConfigRequest,
} from "../../../shared/contracts/config";
import { useNotificationStore } from "../../../shared/state/notificationStore";
import { useShellStore } from "../../../shared/state/shellStore";
import { FormRow } from "./FormRow";
import { SettingsCard } from "./SettingsCard";

const PAGE_SIZE = 20;

interface ArchivePage {
  projectId: string;
  query: string;
  offset: number;
}


const FIRST_PAGE: ArchivePage = { projectId: "", query: "", offset: 0 };

export function SessionArchiveSettings({
  config,
  onUpdate,
}: {
  config: GlobalConfig;
  onUpdate: (patch: UpdateGlobalConfigRequest) => Promise<void>;
}) {
  const { locale } = useLocale();
  const zh = locale === "zh";
  const projects = useShellStore((state) => state.projects);
  const projectNames = useMemo(
    () => new Map(projects.map((project) => [project.id, project.name])),
    [projects],
  );
  const retention =
    config.sessionArchiveRetentionDays === undefined
      ? 7
      : config.sessionArchiveRetentionDays;
  const [days, setDays] = useState(retention ?? 7);
  const [syncedRetention, setSyncedRetention] = useState(retention);
  const [saving, setSaving] = useState(false);
  const [query, setQuery] = useState(FIRST_PAGE.query);
  const [projectId, setProjectId] = useState(FIRST_PAGE.projectId);
  const [offset, setOffset] = useState(FIRST_PAGE.offset);
  const [items, setItems] = useState<SessionArchiveItem[]>([]);
  const [totalCount, setTotalCount] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busyBatchId, setBusyBatchId] = useState<string | null>(null);
  const [deleteItem, setDeleteItem] = useState<SessionArchiveItem | null>(null);
  const [purgeOpen, setPurgeOpen] = useState(false);
  const [purging, setPurging] = useState(false);

  
  
  if (syncedRetention !== retention) {
    setSyncedRetention(retention);
    setDays(retention ?? 7);
  }

  const loadPage = useCallback(async (page: ArchivePage) => {
    setLoading(true);
    setError(null);
    try {
      const result = await agentRuntimeApi.listSessionArchives({
        projectId: page.projectId || undefined,
        q: page.query || undefined,
        limit: PAGE_SIZE,
        offset: page.offset,
      });
      setItems(result.items);
      setTotalCount(result.totalCount);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, []);

  const load = useCallback(
    () => loadPage({ projectId, query, offset }),
    [loadPage, offset, projectId, query],
  );

  const pendingLoad = useRef<number | null>(null);
  const cancelPendingLoad = useCallback(() => {
    if (pendingLoad.current === null) return;
    window.clearTimeout(pendingLoad.current);
    pendingLoad.current = null;
  }, []);
  
  
  const scheduleLoad = useCallback(
    (page: ArchivePage) => {
      cancelPendingLoad();
      pendingLoad.current = window.setTimeout(() => {
        pendingLoad.current = null;
        void loadPage(page);
      }, 200);
    },
    [cancelPendingLoad, loadPage],
  );
  const attachList = useCallback(
    (node: HTMLDivElement | null) => {
      if (!node) return undefined;
      scheduleLoad(FIRST_PAGE);
      return cancelPendingLoad;
    },
    [cancelPendingLoad, scheduleLoad],
  );

  const saveRetention = async (value: number | null) => {
    setSaving(true);
    try {
      await onUpdate({ sessionArchiveRetentionDays: value });
      await load();
    } catch (err) {
      
      console.error("[SessionArchive] retention save failed", err);
    } finally {
      setSaving(false);
    }
  };

  const commitDays = () => {
    const value = Math.max(1, Math.min(3650, Math.trunc(days || 7)));
    setDays(value);
    if (value !== retention) void saveRetention(value);
  };

  const restore = async (item: SessionArchiveItem) => {
    setBusyBatchId(item.archiveBatchId);
    try {
      await agentRuntimeApi.restoreSessionArchive(item.archiveBatchId);
      useNotificationStore.getState().push({
        type: "success",
        message: zh ? "会话已恢复" : "Session restored",
      });
      await load();
    } catch (err) {
      console.error("[SessionArchive] restore failed", err);
      useNotificationStore.getState().push({
        type: "error",
        message: zh
          ? "恢复归档会话失败，可在归档列表重试"
          : "Could not restore the archived session. Retry from Session Archive.",
      });
    } finally {
      setBusyBatchId(null);
    }
  };

  const permanentlyDelete = async () => {
    if (!deleteItem) return;
    setBusyBatchId(deleteItem.archiveBatchId);
    try {
      await agentRuntimeApi.permanentlyDeleteSessionArchive(
        deleteItem.archiveBatchId,
      );
      setDeleteItem(null);
      useNotificationStore.getState().push({
        type: "success",
        message: zh ? "归档会话已彻底删除" : "Archived session permanently deleted",
      });
      await load();
    } catch (err) {
      console.error("[SessionArchive] permanent delete failed", err);
      useNotificationStore.getState().push({
        type: "error",
        message: zh
          ? "彻底删除归档会话失败，请稍后重试"
          : "Could not delete the archived session. Please try again.",
      });
    } finally {
      setBusyBatchId(null);
    }
  };

  
  const filtered = query.trim() !== "" || projectId !== "";

  const purgeArchives = async () => {
    setPurging(true);
    try {
      const result = await agentRuntimeApi.purgeSessionArchives({
        projectId: projectId || undefined,
        q: query.trim() || undefined,
      });
      setPurgeOpen(false);
      setOffset(0);
      useNotificationStore.getState().push({
        type: "success",
        message: zh
          ? `已彻底删除 ${result.deletedBatchCount} 个归档（${result.deletedSessionCount} 个会话）`
          : `Deleted ${result.deletedBatchCount} archive batches (${result.deletedSessionCount} sessions)`,
      });
      await loadPage({ projectId, query, offset: 0 });
    } catch (err) {
      console.error("[SessionArchive] purge failed", err);
      useNotificationStore.getState().push({
        type: "error",
        message: zh
          ? "彻底删除归档失败，请稍后重试"
          : "Could not delete the archives. Please try again.",
      });
    } finally {
      setPurging(false);
    }
  };

  const formatDate = (value: string) =>
    new Date(value).toLocaleString(zh ? "zh-CN" : "en-US");

  return (
    <div className="space-y-6" ref={attachList}>
      <div>
        <h2 className="text-lg font-semibold">
          {zh ? "会话归档" : "Session Archive"}
        </h2>
        <p className="mt-1 text-sm text-muted-foreground">
          {zh
            ? "恢复归档会话，或彻底删除不再需要的历史。"
            : "Restore archived sessions or permanently remove history you no longer need."}
        </p>
      </div>

      <SettingsCard
        title={zh ? "自动清理" : "Automatic cleanup"}
        descriptionMode="inline"
        description={
          zh
            ? "归档达到保留期限后将被彻底删除。"
            : "Archives are permanently deleted after the retention period."
        }
        icon={Archive}
      >
        <div className="settings-rows">
          <FormRow
            label={zh ? "自动清理归档会话" : "Automatically clean up archives"}
            description={
              retention === null
                ? zh
                  ? "已关闭；归档会一直保留，直到手动彻底删除。"
                  : "Disabled; archives remain until manually deleted."
                : zh
                  ? "默认保留 7 天，可自定义。"
                  : "The default retention is 7 days and can be customized."
            }
          >
            <Switch
              size="sm"
              checked={retention !== null}
              disabled={saving}
              onChange={(selected) =>
                void saveRetention(selected ? days : null)
              }
              aria-label={
                zh ? "自动清理归档会话" : "Automatically clean up archives"
              }
            />
          </FormRow>
          {retention !== null && (
            <FormRow label={zh ? "保留天数" : "Retention days"}>
              <div className="flex items-center gap-2">
                <input
                  type="number"
                  aria-label={zh ? "保留天数" : "Retention days"}
                  className="settings-input w-24"
                  min={1}
                  max={3650}
                  value={days}
                  disabled={saving}
                  onChange={(event) => setDays(Number(event.target.value))}
                  onBlur={commitDays}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") event.currentTarget.blur();
                  }}
                />
                <span className="text-xs text-muted-foreground">
                  {zh ? "天" : "days"}
                </span>
              </div>
            </FormRow>
          )}
        </div>
      </SettingsCard>

      <SettingsCard title={zh ? "已归档会话" : "Archived sessions"}>
        <div className="flex flex-wrap gap-2 border-b border-border/40 p-3">
          <input
            className="settings-input min-w-56 flex-1"
            value={query}
            onChange={(event) => {
              const nextQuery = event.target.value;
              setQuery(nextQuery);
              setOffset(0);
              scheduleLoad({ projectId, query: nextQuery, offset: 0 });
            }}
            placeholder={zh ? "搜索标题或提示…" : "Search title or prompt…"}
            aria-label={zh ? "搜索归档会话" : "Search archived sessions"}
          />
          <select
            className="settings-input min-w-40"
            value={projectId}
            onChange={(event) => {
              const nextProjectId = event.target.value;
              setProjectId(nextProjectId);
              setOffset(0);
              scheduleLoad({ projectId: nextProjectId, query, offset: 0 });
            }}
            aria-label={zh ? "按项目筛选" : "Filter by project"}
          >
            <option value="">{zh ? "所有项目" : "All projects"}</option>
            {projects.map((project) => (
              <option key={project.id} value={project.id}>{project.name}</option>
            ))}
          </select>
          <Button
            size="sm"
            variant="danger"
            disabled={loading || totalCount === 0 || busyBatchId !== null}
            onClick={() => setPurgeOpen(true)}
          >
            <Trash2 size={13} />
            {filtered
              ? zh
                ? "删除筛选结果"
                : "Delete matching"
              : zh
                ? "全部删除"
                : "Delete all"}
          </Button>
        </div>

        {error ? (
          <div className="p-4 text-sm text-danger" role="alert">{error}</div>
        ) : loading ? (
          <div className="p-6 text-center text-sm text-muted-foreground">
            {zh ? "正在加载…" : "Loading…"}
          </div>
        ) : items.length === 0 ? (
          <div className="p-8 text-center text-sm text-muted-foreground">
            {zh ? "暂无归档会话" : "No archived sessions"}
          </div>
        ) : (
          <div className="divide-y divide-border/40">
            {items.map((item) => {
              const busy = busyBatchId === item.archiveBatchId;
              return (
                <div key={item.archiveBatchId} className="flex gap-4 p-4">
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-sm font-medium">
                      {item.title || item.prompt || item.rootSessionId}
                    </div>
                    <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
                      <span>{projectNames.get(item.projectId) ?? item.projectId}</span>
                      <span>{zh ? "归档于" : "Archived"} {formatDate(item.archivedAt)}</span>
                      <span>{zh ? `${item.sessionCount} 个会话` : `${item.sessionCount} sessions`}</span>
                      <span>
                        {item.scheduledDeletionAt
                          ? `${zh ? "预计删除" : "Scheduled deletion"} ${formatDate(item.scheduledDeletionAt)}`
                          : zh
                            ? "自动清理已关闭"
                            : "Automatic cleanup disabled"}
                      </span>
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    <Button
                      size="sm"
                      variant="secondary"
                      pending={busy}
                      disabled={busyBatchId !== null}
                      onClick={() => void restore(item)}
                    >
                      <ArchiveRestore size={13} />
                      {zh ? "恢复" : "Restore"}
                    </Button>
                    <Button
                      size="sm"
                      variant="danger"
                      disabled={busyBatchId !== null}
                      onClick={() => setDeleteItem(item)}
                    >
                      <Trash2 size={13} />
                      {zh ? "彻底删除" : "Delete permanently"}
                    </Button>
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {totalCount > PAGE_SIZE && (
          <div className="flex items-center justify-between border-t border-border/40 p-3">
            <span className="text-xs text-muted-foreground">
              {offset + 1}–{Math.min(offset + PAGE_SIZE, totalCount)} / {totalCount}
            </span>
            <div className="flex gap-2">
              <Button
                size="sm"
                variant="ghost"
                disabled={offset === 0}
                onClick={() => {
                  const next = Math.max(0, offset - PAGE_SIZE);
                  setOffset(next);
                  scheduleLoad({ projectId, query, offset: next });
                }}
              >
                {zh ? "上一页" : "Previous"}
              </Button>
              <Button
                size="sm"
                variant="ghost"
                disabled={offset + PAGE_SIZE >= totalCount}
                onClick={() => {
                  const next = offset + PAGE_SIZE;
                  setOffset(next);
                  scheduleLoad({ projectId, query, offset: next });
                }}
              >
                {zh ? "下一页" : "Next"}
              </Button>
            </div>
          </div>
        )}
      </SettingsCard>

      <Dialog
        open={deleteItem !== null}
        onClose={() => { if (busyBatchId === null) setDeleteItem(null); }}
      >
        <DialogContent size="sm">
            <DialogHeader>
              <DialogIcon><Trash2 className="text-danger" size={18} /></DialogIcon>
              <DialogTitle>{zh ? "彻底删除归档会话" : "Permanently delete archive"}</DialogTitle>
            </DialogHeader>
            <DialogBody>
              {deleteItem && (zh
                ? `彻底删除「${deleteItem.title || deleteItem.prompt}」及其归档批次中的 ${deleteItem.sessionCount} 个会话？相关消息、步骤、事件、历史和产物将永久删除，此操作不可撤销。`
                : `Permanently delete “${deleteItem.title || deleteItem.prompt}” and the ${deleteItem.sessionCount} sessions in its archive batch? Their messages, steps, events, history, and artifacts will be permanently removed. This cannot be undone.`)}
            </DialogBody>
            <DialogFooter>
              <Button variant="ghost" size="sm" onClick={() => setDeleteItem(null)}>
                {zh ? "取消" : "Cancel"}
              </Button>
              <Button
                variant="danger"
                size="sm"
                pending={busyBatchId === deleteItem?.archiveBatchId}
                onClick={() => void permanentlyDelete()}
              >
                {zh ? "彻底删除" : "Delete permanently"}
              </Button>
            </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        open={purgeOpen}
        onClose={() => { if (!purging) setPurgeOpen(false); }}
      >
        <DialogContent size="sm">
            <DialogHeader>
              <DialogIcon><Trash2 className="text-danger" size={18} /></DialogIcon>
              <DialogTitle>
                {filtered
                  ? zh
                    ? "彻底删除筛选出的归档"
                    : "Permanently delete matching archives"
                  : zh
                    ? "彻底删除全部归档"
                    : "Permanently delete all archives"}
              </DialogTitle>
            </DialogHeader>
            <DialogBody>
              {filtered
                ? zh
                  ? `当前筛选命中 ${totalCount} 个归档批次。删除会移除这些归档中的全部会话（含所有分页），相关消息、步骤、事件、历史和产物将永久删除，此操作不可撤销。`
                  : `The current filter matches ${totalCount} archive batches. Deleting them removes every session in those archives, on every page, with their messages, steps, events, history, and artifacts. This cannot be undone.`
                : zh
                  ? `彻底删除全部 ${totalCount} 个归档批次及其中的全部会话？相关消息、步骤、事件、历史和产物将永久删除，此操作不可撤销。`
                  : `Permanently delete all ${totalCount} archive batches and every session they hold? Their messages, steps, events, history, and artifacts will be removed. This cannot be undone.`}
            </DialogBody>
            <DialogFooter>
              <Button
                variant="ghost"
                size="sm"
                disabled={purging}
                onClick={() => setPurgeOpen(false)}
              >
                {zh ? "取消" : "Cancel"}
              </Button>
              <Button
                variant="danger"
                size="sm"
                pending={purging}
                onClick={() => void purgeArchives()}
              >
                {zh ? "彻底删除" : "Delete permanently"}
              </Button>
            </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
