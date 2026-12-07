import {
  useCallback,
  useRef,
  useState,
  useSyncExternalStore,
  type DragEvent,
  type KeyboardEvent,
} from "react";
import { Paperclip, Pencil, X } from "@/shared/ui/icons";
import { GripVertical, ArrowUpToLine } from "lucide-react";
import type { QueuedInput } from "../../adapters/transport/agentRuntime";
import type { RuntimeContentPart } from "../../adapters/transport/runtimeMedia";
import { runtimeMedia } from "../../adapters/transport/runtimeMedia";
import { useLocale } from "../../shared/hooks/useLocale";
import { LoadingIcon } from "@/shared/ui/ui/LoadingIcon";
import { AnimatePresence, motion } from "motion/react";
import { ReducedMotionConfig, spring, transition as motionTransition, useTempoTransition } from "../../shared/design/animateMotion";

interface Props {
  items: QueuedInput[];
  pendingItems?: QueuedInput[];
  onRemove: (itemId: string) => void | Promise<void>;
  onForce: (itemId: string) => void | Promise<void>;
  onReorder?: (itemId: string, toIndex: number) => Promise<void>;
  onEdit?: (item: QueuedInput) => Promise<void>;
  editDisabledReason?: string;
}

function previewMessage(message: string, max = 56): string {
  const trimmed = message.trim().replace(/\s+/g, " ");
  if (trimmed.length <= max) return trimmed;
  return `${trimmed.slice(0, max - 1)}…`;
}

const MAX_VISIBLE_THUMBS = 3;

const MAX_CACHED_THUMBS = 32;

interface QueueThumbEntry {
  url?: string;
  controller?: AbortController;
  users: number;
}

const thumbEntries = new Map<string, QueueThumbEntry>();
const thumbListeners = new Set<() => void>();

function emitThumb() {
  for (const listener of thumbListeners) listener();
}







function subscribeThumb(assetId: string, listener: () => void): () => void {
  const existing = thumbEntries.get(assetId);
  const entry: QueueThumbEntry = existing ?? { users: 0 };
  if (!existing) thumbEntries.set(assetId, entry);
  entry.users += 1;
  if (!entry.url && !entry.controller) {
    const controller = new AbortController();
    entry.controller = controller;
    void runtimeMedia
      .blob(assetId, controller.signal)
      .then((blob) => {
        if (thumbEntries.get(assetId) !== entry) return;
        entry.url = URL.createObjectURL(blob);
        entry.controller = undefined;
        if (thumbEntries.size > MAX_CACHED_THUMBS) {
          for (const [id, cached] of thumbEntries) {
            if (thumbEntries.size <= MAX_CACHED_THUMBS) break;
            if (id === assetId || !cached.url || cached.users > 0) continue;
            thumbEntries.delete(id);
            URL.revokeObjectURL(cached.url);
          }
        }
        emitThumb();
      })
      .catch(() => {
        if (thumbEntries.get(assetId) === entry) entry.controller = undefined;
      });
  }
  thumbListeners.add(listener);
  return () => {
    thumbListeners.delete(listener);
    const current = thumbEntries.get(assetId);
    if (!current) return;
    current.users -= 1;
    if (current.users > 0 || current.url) return;
    current.controller?.abort();
    thumbEntries.delete(assetId);
  };
}

function thumbSnapshot(assetId: string): string | undefined {
  return thumbEntries.get(assetId)?.url;
}

function QueueMediaThumb({ assetId }: { assetId: string }) {
  const subscribe = useCallback(
    (listener: () => void) => subscribeThumb(assetId, listener),
    [assetId],
  );
  const getUrl = useCallback(() => thumbSnapshot(assetId), [assetId]);
  const url = useSyncExternalStore(subscribe, getUrl);
  if (!url)
    return (
      <span className="queue-media-thumb inline-flex size-5 shrink-0 items-center justify-center rounded bg-muted/70 text-muted-foreground">
        <Paperclip size={10} aria-hidden />
      </span>
    );
  return (
    <img
      src={url}
      alt=""
      className="queue-media-thumb size-5 shrink-0 rounded object-cover ring-1 ring-border/50"
    />
  );
}

function QueueMediaIndicators({ parts }: { parts?: RuntimeContentPart[] }) {
  const media = parts?.filter((p) => p.type !== "text");
  if (!media?.length) return null;
  const images = media.filter((p) => p.type === "image");
  const files = media.length - images.length;
  return (
    <span className="flex shrink-0 items-center gap-1">
      {images.slice(0, MAX_VISIBLE_THUMBS).map((p, i) => (
        <QueueMediaThumb key={`${p.assetId}-${i}`} assetId={p.assetId} />
      ))}
      {images.length > MAX_VISIBLE_THUMBS && (
        <span className="text-[10px] tabular-nums text-muted-foreground">
          +{images.length - MAX_VISIBLE_THUMBS}
        </span>
      )}
      {files > 0 && (
        <span className="inline-flex h-5 items-center gap-0.5 rounded-full bg-muted/70 px-1.5 text-[10px] tabular-nums text-muted-foreground">
          <Paperclip size={10} aria-hidden />
          {files}
        </span>
      )}
    </span>
  );
}

export function InputQueueStrip({
  items,
  pendingItems = [],
  onRemove,
  onForce,
  onReorder,
  onEdit,
  editDisabledReason,
}: Props) {
  const { t, locale } = useLocale();
  const [moving, setMoving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const rowMove = useTempoTransition(spring.reflow);
  const rowFade = useTempoTransition(motionTransition.fade);
  const [forcingId, setForcingId] = useState<string | null>(null);
  const [dropHint, setDropHint] = useState<{
    id: string;
    position: "above" | "below";
  } | null>(null);
  const busy = useRef(false);
  const runAction = async (action: () => void | Promise<void>) => {
    if (busy.current) return;
    busy.current = true;
    setMoving(true);
    setError(null);
    try {
      await action();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      busy.current = false;
      setMoving(false);
    }
  };
  const forceItem = async (itemId: string) => {
    setForcingId(itemId);
    try {
      await runAction(() => onForce(itemId));
    } finally {
      setForcingId((current) => (current === itemId ? null : current));
    }
  };
  
  
  
  const unconfirmed = pendingItems.filter(pending => !items.some(item => item.id === pending.id));
  const visible = [...items, ...unconfirmed].filter(
    item => item.messageSource !== "system_injection" && item.id !== forcingId,
  );
  const fullIndexOf = (itemId: string) =>
    items.findIndex((item) => item.id === itemId);
  const canReorder = Boolean(onReorder) && !unconfirmed.length && visible.length > 1;

  const clearDragState = () => {
    setDraggingId(null);
    setDropHint(null);
  };

  const handleItemDragStart =
    (itemId: string) => (event: DragEvent<HTMLButtonElement>) => {
      event.dataTransfer?.setData("text/plain", itemId);
      if (event.dataTransfer) event.dataTransfer.effectAllowed = "move";
      setDraggingId(itemId);
    };

  const handleItemDragOver =
    (itemId: string) => (event: DragEvent<HTMLLIElement>) => {
      if (!draggingId || draggingId === itemId) return;
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = "move";
      const rect = event.currentTarget.getBoundingClientRect();
      const position =
        event.clientY > rect.top + rect.height / 2 ? "below" : "above";
      setDropHint((prev) =>
        prev && prev.id === itemId && prev.position === position
          ? prev
          : { id: itemId, position },
      );
    };

  const handleItemDrop =
    (itemId: string) =>
    (event: DragEvent<HTMLLIElement>) => {
      event.preventDefault();
      const sourceId = draggingId;
      clearDragState();
      if (!sourceId || !onReorder || sourceId === itemId) return;
      const from = fullIndexOf(sourceId);
      const target = fullIndexOf(itemId);
      if (from === -1 || target === -1) return;
      const rect = event.currentTarget.getBoundingClientRect();
      const below = event.clientY > rect.top + rect.height / 2;
      
      const gap = below ? target + 1 : target;
      const to = Math.max(0, Math.min(items.length - 1, gap > from ? gap - 1 : gap));
      if (to === from) return;
      void runAction(() => onReorder(sourceId, to));
    };

  const handleItemKeyDown =
    (itemId: string, index: number) =>
    (event: KeyboardEvent<HTMLButtonElement>) => {
      if (!onReorder || moving) return;
      
      const neighbour =
        event.key === "ArrowUp" && index > 0
          ? visible[index - 1]
          : event.key === "ArrowDown" && index < visible.length - 1
            ? visible[index + 1]
            : undefined;
      if (!neighbour) return;
      event.preventDefault();
      const to = fullIndexOf(neighbour.id);
      if (to === -1 || to === fullIndexOf(itemId)) return;
      void runAction(() => onReorder(itemId, to));
    };

  if (!visible.length && !error) return null;

  return (
    <div className="input-queue-strip pointer-events-auto mb-1.5 w-full min-w-0">
      <div className="input-queue-strip-header mb-1 flex items-center justify-between px-1 text-[10px] text-muted-foreground/70">
        <span>{t("inputQueueTitle", { count: visible.length })}</span>
      </div>
      <ReducedMotionConfig>
      <ul
        className="input-queue-strip-list flex max-h-32 flex-col gap-1 overflow-y-auto overscroll-contain"
        onDragOver={(e) => {
          if (draggingId) e.preventDefault();
        }}
        onDrop={(e) => e.preventDefault()}
      >
        <AnimatePresence initial={false} mode="popLayout">
        {visible.map((item, index) => (
          <motion.li
            key={item.id}
            layout="position"
            aria-busy={unconfirmed.includes(item) || undefined}
            initial={{ opacity: 0, y: 8 }}
            animate={{
              opacity: draggingId === item.id ? 0.4 : 1,
              y: 0,
              transition: { ...rowMove, opacity: rowFade },
            }}
            exit={{ opacity: 0, scale: 0.96, transition: rowFade }}
            transition={rowMove}
            className="input-queue-strip-item relative flex shrink-0 items-center gap-1.5 rounded-lg border border-border bg-background px-2.5 py-1 text-[11px] text-foreground"
            onDragOver={canReorder ? handleItemDragOver(item.id) : undefined}
            onDrop={canReorder ? handleItemDrop(item.id) : undefined}
          >
            {dropHint?.id === item.id && (
              <span
                aria-hidden
                className={`pointer-events-none absolute inset-x-1 z-10 h-0.5 rounded-full bg-primary/80 ${
                  dropHint.position === "above" ? "-top-1.5" : "-bottom-1.5"
                }`}
              />
            )}
            {unconfirmed.includes(item) && (
              <LoadingIcon size={11} className="shrink-0 text-muted-foreground" aria-hidden />
            )}
            <span className="min-w-0 flex-1 truncate" title={item.message}>
              {previewMessage(item.message)}
            </span>
            <QueueMediaIndicators parts={item.contentParts} />
            {canReorder && (
              <button
                type="button"
                draggable={!moving}
                onDragStart={handleItemDragStart(item.id)}
                onDragEnd={clearDragState}
                onKeyDown={handleItemKeyDown(item.id, index)}
                disabled={moving || unconfirmed.includes(item)}
                aria-label={
                  locale === "zh"
                    ? `拖动调整顺序,当前第 ${index + 1} 项`
                    : `Drag to reorder, item ${index + 1}`
                }
                title={
                  locale === "zh"
                    ? "拖动调整顺序(聚焦后可用 ↑/↓)"
                    : "Drag to reorder (focus and use ↑/↓)"
                }
                className="input-queue-strip-btn inline-flex size-6 shrink-0 cursor-grab items-center justify-center rounded-full text-muted-foreground hover:bg-primary/10 hover:text-primary active:cursor-grabbing disabled:cursor-not-allowed disabled:opacity-30"
              >
                <GripVertical size={12} aria-hidden />
              </button>
            )}
            <button
              type="button"
              disabled={moving || unconfirmed.includes(item)}
              aria-label={t("inputQueueForce")}
              title={t("inputQueueForce")}
              className="input-queue-strip-btn inline-flex size-6 shrink-0 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-primary/10 hover:text-primary"
              onClick={() => void forceItem(item.id)}
            >
              <ArrowUpToLine size={13} aria-hidden />
            </button>
            {onEdit && (
              <button
                type="button"
                disabled={moving || unconfirmed.includes(item) || Boolean(editDisabledReason)}
                aria-label={`${locale === "zh" ? "编辑队列消息" : "Edit queued message"} ${index + 1}`}
                title={
                  editDisabledReason ||
                  (locale === "zh"
                    ? "移出队列并编辑"
                    : "Remove from queue and edit")
                }
                className="input-queue-strip-btn inline-flex size-6 shrink-0 items-center justify-center rounded-full text-muted-foreground hover:bg-primary/10 hover:text-primary disabled:opacity-30 disabled:cursor-not-allowed"
                onClick={() => void runAction(() => onEdit(item))}
              >
                <Pencil size={12} aria-hidden />
              </button>
            )}
            <button
              type="button"
              aria-label={t("inputQueueRemove")}
              disabled={moving || unconfirmed.includes(item)}
              className="input-queue-strip-btn inline-flex size-6 shrink-0 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-destructive/10 hover:text-destructive"
              onClick={() => void runAction(() => onRemove(item.id))}
            >
              <X size={12} />
            </button>
          </motion.li>
        ))}
        </AnimatePresence>
      </ul>
      </ReducedMotionConfig>
      {error && (
        <p data-error-toast="off" role="alert" className="px-2 py-1 text-xs text-danger">
          {error}
        </p>
      )}
    </div>
  );
}
