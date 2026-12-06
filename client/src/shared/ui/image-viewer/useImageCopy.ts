import { useCallback, useSyncExternalStore } from "react";
import { copyImageToClipboard } from "../../../adapters/electron/imageClipboard";
import { listen } from "../../core/dom";
import { useLocale } from "../../hooks/useLocale";
import { useNotificationStore } from "../../state/notificationStore";
import { useOptionalContextMenu } from "../context-menu/ContextMenuProvider";


const NOTICE_ID = "image-copy";
const NOTICE_DURATION_MS = 1800;
const FAILURE_DURATION_MS = 3000;


export function useImageCopier(): (src: string) => Promise<boolean> {
  const { t } = useLocale();
  return useCallback(
    async (src: string) => {
      const copied = await copyImageToClipboard(src);
      useNotificationStore.getState().push({
        id: NOTICE_ID,
        type: copied ? "success" : "error",
        message: t(copied ? "imageCopied" : "imageCopyFailed"),
        duration: copied ? NOTICE_DURATION_MS : FAILURE_DURATION_MS,
        resurface: true,
      });
      return copied;
    },
    [t],
  );
}








export function useImageCopyMenu(src: string | undefined, label: string) {
  const { t } = useLocale();
  const copyImage = useImageCopier();
  const menu = useOptionalContextMenu(() => ({
    label,
    entries: src
      ? [
          {
            type: "action" as const,
            id: "copy-image",
            label: t("contextCopyImage"),
            run: async () => {
              await copyImage(src);
            },
          },
        ]
      : [],
  }));
  return src ? menu : {};
}


const noSnapshot = () => 0;
const noopCleanup = () => undefined;


export function useImageCopyShortcut(src: string | undefined): void {
  const copyImage = useImageCopier();
  
  
  
  const subscribe = useCallback(
    (notify: () => void) => {
      void notify;
      if (!src) return () => undefined;
      const onKeyDown = (event: KeyboardEvent) => {
        if (!(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey)
          return;
        if (event.key.toLowerCase() !== "c") return;
        const target = event.target;
        if (
          target instanceof Element &&
          target.closest(
            'input, textarea, [contenteditable=""], [contenteditable="true"]',
          )
        )
          return;
        
        event.preventDefault();
        event.stopPropagation();
        void copyImage(src);
      };
      return (
        listen(window, "keydown", onKeyDown, { capture: true }) ?? noopCleanup
      );
    },
    [copyImage, src],
  );
  useSyncExternalStore(subscribe, noSnapshot, noSnapshot);
}
