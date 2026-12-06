import { useCallback, useRef, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { Clipboard, FileText, Paperclip, X, RotateCcw } from "@/shared/ui/icons";
import {
  blur,
  ReducedMotionConfig,
  spring,
  transition as motionTransition,
  useTempoTransition,
} from "../../shared/design/animateMotion";
import type { MediaDraft } from "./useMediaDraft";
import { MediaAttachment } from "./MediaParts";
export function MediaAttachButton({
  media,
  disabled,
}: {
  media: MediaDraft;
  disabled?: boolean;
}) {
  const ref = useRef<HTMLInputElement>(null);
  return (
    <>
      <input
        ref={ref}
        type="file"
        multiple
        hidden
        onChange={(e) => {
          media.add(Array.from(e.target.files ?? []));
          e.target.value = "";
        }}
      />
      <button
        type="button"
        disabled={disabled}
        aria-label="添加附件 / Attach files"
        title="添加附件 / Attach files"
        className="agent-dock-composer-chip inline-flex size-8 items-center justify-center rounded-full disabled:opacity-50"
        onClick={() => ref.current?.click()}
      >
        <Paperclip size={15} />
      </button>
    </>
  );
}
export function MediaDraftPreview({ media }: { media: MediaDraft }) {
  const textItems = media.items.filter((item) => item.text !== undefined);
  const attachments = media.items.filter(
    (item) => item.text === undefined && !item.error,
  );
  const fade = useTempoTransition(motionTransition.fade);
  const move = useTempoTransition(spring.reflow);
  return (
    <div aria-live="polite" className="max-h-64 w-full overflow-y-auto text-xs">
      {media.error && (
        <p role="alert" className="text-danger">
          {media.error}
        </p>
      )}
      {

}
      <div className="relative flex max-w-full flex-wrap items-start gap-2">
        <ReducedMotionConfig>
          <AnimatePresence initial={false} mode="popLayout">
            {attachments.map((item) => (
              <motion.div
                key={item.id}
                initial={{ opacity: 0, y: 4 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, scale: 0.98, transition: fade }}
                transition={move}
                className="max-w-full"
              >
                <MediaAttachment
                  id={item.asset?.id}
                  initialAsset={item.asset}
                  mediaType={item.file.type}
                  filename={item.file.name}
                  size={item.imageSize}
                  onRemove={() => media.remove(item.id)}
                />
              </motion.div>
            ))}
          </AnimatePresence>
        </ReducedMotionConfig>
      </div>
      {media.items
        .filter((item) => item.error && item.text === undefined)
        .map((item) => (
          <div
            key={item.id}
            className="my-1 flex items-center gap-2 rounded-lg bg-surface/60 px-2 py-1"
          >
            <span className="min-w-0 flex-1 truncate" title={item.file.name}>
              {item.file.name}
            </span>
            <span role="alert" className="text-danger">{item.error}</span>
            <button
              type="button"
              aria-label={`重试 ${item.file.name}`}
              onClick={() => media.retry(item.id)}
            >
              <RotateCcw size={12} />
            </button>
            <button
              type="button"
              aria-label={`移除 ${item.file.name}`}
              onClick={() => media.remove(item.id)}
            >
              <X size={12} />
            </button>
          </div>
        ))}
      {textItems.map((item) => (
        <TextDraftAttachment
          key={item.id}
          filename={item.file.name}
          text={item.text ?? ""}
          onRemove={() => media.remove(item.id)}
        />
      ))}
    </div>
  );
}

function TextDraftAttachment({
  filename,
  text,
  onRemove,
}: {
  filename: string;
  text: string;
  onRemove: () => void;
}) {
  const [opened, setOpened] = useState(false);
  
  
  const attachDialog = useCallback((node: HTMLDialogElement | null) => {
    if (node && !node.open) node.showModal();
  }, []);
  return (
    <div className="relative my-1 max-w-full rounded-xl border border-border/50 bg-surface/60 p-2 text-xs">
      <button
        type="button"
        className="max-w-[calc(100%-2rem)] truncate text-left text-primary hover:underline"
        title="预览文本摘要 / Preview text summary"
        onClick={() => setOpened(true)}
      >
        <FileText className="mr-1 inline-block" size={13} />
        {filename}
        <span className="ml-2 text-muted-foreground">
          {text.length.toLocaleString()} 字符 / chars
        </span>
      </button>
      <button
        type="button"
        aria-label={`移除 ${filename}`}
        title="移除附件 / Remove attachment"
        className="absolute right-1.5 top-1.5 inline-flex size-6 items-center justify-center rounded-full border border-border/70 bg-background/90 text-muted-foreground"
        onClick={onRemove}
      >
        <X size={13} />
      </button>
      {opened && (
        <dialog
          ref={attachDialog}
          onClose={() => setOpened(false)}
          aria-modal="true"
          aria-label={filename}
          className="media-preview-dialog"
        >
          <div className="flex max-h-[80vh] w-[min(90vw,900px)] flex-col gap-3 rounded-xl bg-background p-4 text-foreground">
            <div className="flex items-center justify-between gap-3">
              <h2 className="truncate text-sm font-medium">{filename}</h2>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  className="inline-flex items-center gap-1 rounded-md border border-border px-2 py-1 text-xs hover:bg-surface"
                  onClick={() => void navigator.clipboard.writeText(text)}
                >
                  <Clipboard size={13} />
                  复制
                </button>
                <button
                  type="button"
                  aria-label="关闭 / Close"
                  className="text-foreground"
                  onClick={() => setOpened(false)}
                >
                  <X size={18} />
                </button>
              </div>
            </div>
            <pre className="min-h-0 flex-1 overflow-auto whitespace-pre-wrap break-words rounded-lg bg-surface/70 p-3 text-left text-xs leading-5">
              {text}
            </pre>
          </div>
        </dialog>
      )}
    </div>
  );
}
