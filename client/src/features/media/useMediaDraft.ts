import { useCallback, useId, useRef, useSyncExternalStore } from "react";
import {
  runtimeMedia,
  type RuntimeAsset,
  type RuntimeContentPart,
} from "../../adapters/transport/runtimeMedia";
import { createScopedDraftState } from "./scopedDraftState";
import {
  readImageIntrinsicSize,
  type ImageIntrinsicSize,
} from "./imageIntrinsicSize";
import { getMediaAttachmentKind } from "./mediaAttachmentKind";

export const mediaDraftItems = createScopedDraftState<DraftMedia[]>();

export const mediaDraftErrors = createScopedDraftState<string | null>();



const MAX_CONCURRENT_UPLOADS = 2;
const BUSY_RETRY_DELAYS_MS = [250, 750];

export interface DraftMedia {
  retained?: boolean;
  id: string;
  file: File;
  text?: string;
  asset?: RuntimeAsset;
  error?: string;
  
  queued?: boolean;
  
  imageSize?: ImageIntrinsicSize;
  uploading: boolean;
  controller: AbortController;
}

export interface UploadedDraft {
  
  parts: RuntimeContentPart[];
  
  itemIds: string[];
}





const LIFECYCLE_SNAPSHOT = 0;
const lifecycleSnapshot = () => LIFECYCLE_SNAPSHOT;
const noop = () => {};

let activeUploads = 0;
const waitingUploads: Array<() => void> = [];




const inflightUploads = new Map<string, Promise<void>>();

function acquireUploadSlot(start: () => void) {
  if (activeUploads < MAX_CONCURRENT_UPLOADS) {
    activeUploads += 1;
    start();
    return;
  }
  waitingUploads.push(start);
}

function releaseUploadSlot() {
  activeUploads = Math.max(0, activeUploads - 1);
  const next = waitingUploads.shift();
  if (!next) return;
  activeUploads += 1;
  next();
}


export function resetMediaUploadQueue() {
  activeUploads = 0;
  waitingUploads.length = 0;
  inflightUploads.clear();
}

function toParts(items: DraftMedia[]): RuntimeContentPart[] {
  return items.flatMap((item): RuntimeContentPart[] => {
    if (item.text !== undefined)
      return [
        {
          type: "text",
          text: item.text,
          attachmentName: item.file.name,
        },
      ];
    if (!item.asset) return [];
    return [
      {
        type:
          item.asset.mediaType.startsWith("image/") &&
          item.asset.mediaType !== "image/svg+xml"
            ? "image"
            : item.asset.mediaType.startsWith("audio/")
              ? "audio"
              : item.asset.mediaType.startsWith("video/")
                ? "video"
                : "file",
        assetId: item.asset.id,
      },
    ];
  });
}

function isBusyUploadError(error: unknown) {
  return Boolean(
    error && typeof error === "object" && (error as { busy?: boolean }).busy,
  );
}

export async function prepareQueuedMedia(
  parts: RuntimeContentPart[] = [],
): Promise<DraftMedia[]> {
  const restored: Array<DraftMedia | null> = await Promise.all(
    parts
      .map(async (part) => {
        if (part.type === "text") {
          if (!part.attachmentName) return null;
          return {
            id: crypto.randomUUID(),
            file: new File([part.text], part.attachmentName, {
              type: "text/plain",
            }),
            text: part.text,
            uploading: false,
            controller: new AbortController(),
          } satisfies DraftMedia;
        }
        const { asset } = await runtimeMedia.metadata(part.assetId);
        return {
          id: crypto.randomUUID(),
          file: new File([], asset.filename, { type: asset.mediaType }),
          asset,
          retained: true,
          uploading: false,
          controller: new AbortController(),
        } satisfies DraftMedia;
      }),
  );
  return restored.filter((item) => item !== null);
}







export async function restoreDraftMedia(
  parts: RuntimeContentPart[] = [],
): Promise<DraftMedia[]> {
  const settled = await Promise.allSettled(
    parts
      .map(async (part) => {
        if (part.type === "text") {
          if (!part.attachmentName) return null;
          return {
            id: crypto.randomUUID(),
            file: new File([part.text], part.attachmentName, {
              type: "text/plain",
            }),
            text: part.text,
            uploading: false,
            controller: new AbortController(),
          } satisfies DraftMedia;
        }
        const { asset } = await runtimeMedia.metadata(part.assetId);
        return {
          id: crypto.randomUUID(),
          file: new File([], asset.filename, { type: asset.mediaType }),
          asset,
          uploading: false,
          controller: new AbortController(),
        } satisfies DraftMedia;
      }),
  );
  return settled.flatMap((entry) =>
    entry.status === "fulfilled" && entry.value !== null ? [entry.value] : [],
  );
}

function pad2(value: number) {
  return String(value).padStart(2, "0");
}






function pastedTextFilename(now = new Date()) {
  const date = [
    now.getFullYear(),
    pad2(now.getMonth() + 1),
    pad2(now.getDate()),
  ].join("");
  const time = [now.getHours(), now.getMinutes(), now.getSeconds()]
    .map(pad2)
    .join(":");
  return `粘贴文本 · ${date}-${time}.txt`;
}

export function useMediaDraft(
  projectId: string,
  onPartsChange?: (parts: RuntimeContentPart[]) => void,
  scope?: string,
) {
  const instance = useId();
  const key = scope ?? `media-instance:${instance}:${projectId}`;
  const uploadPrefix = `${key}:`;
  const [items, setItems, readItems] = mediaDraftItems.useDraft(key, () => []);
  const [error, setError] = mediaDraftErrors.useDraft(key, () => null);
  




  const subscribeScope = useCallback(() => {
    return () => {
      if (scope) return;
      for (const item of readItems()) item.controller.abort();
      setItems([]);
      setError(null);
    };
  }, [scope, readItems, setItems, setError]);
  useSyncExternalStore(subscribeScope, lifecycleSnapshot, lifecycleSnapshot);
  



  const upload = useCallback(
    (item: DraftMedia, uploadProjectId = projectId) => {
      const slotKey = `${uploadPrefix}${item.id}`;
      let settle!: () => void;
      const settled = new Promise<void>((resolve) => {
        settle = resolve;
      });
      inflightUploads.set(slotKey, settled);
      let finished = false;
      let slotHeld = false;
      const finish = () => {
        if (finished) return;
        finished = true;
        item.controller.signal.removeEventListener("abort", finish);
        if (inflightUploads.get(slotKey) === settled)
          inflightUploads.delete(slotKey);
        if (slotHeld) {
          slotHeld = false;
          releaseUploadSlot();
        }
        settle();
      };
      
      item.controller.signal.addEventListener("abort", finish, { once: true });
      acquireUploadSlot(() => {
        if (finished) {
          releaseUploadSlot();
          return;
        }
        slotHeld = true;
        item.queued = false;
        setItems((all) =>
          all.map((x) => (x.id === item.id && x.queued ? { ...x, queued: false } : x)),
        );
        void (async () => {
          try {
            for (let attempt = 0; ; attempt += 1) {
              try {
                const asset = await runtimeMedia.upload(
                  uploadProjectId,
                  item.file,
                  item.controller.signal,
                );
                if (item.controller.signal.aborted) {
                  void runtimeMedia.remove(asset.id).catch(() => {});
                  return;
                }
                
                item.asset = asset;
                item.uploading = false;
                item.queued = false;
                setItems((all) =>
                  all.map((x) =>
                    x.id === item.id
                      ? { ...x, asset, uploading: false, queued: false }
                      : x,
                  ),
                );
                return;
              } catch (e) {
                if (item.controller.signal.aborted) return;
                const delay = BUSY_RETRY_DELAYS_MS[attempt];
                if (delay !== undefined && isBusyUploadError(e)) {
                  await new Promise((resolve) => setTimeout(resolve, delay));
                  continue;
                }
                const failure = e instanceof Error ? e.message : String(e);
                item.uploading = false;
                item.queued = false;
                item.error = failure;
                setItems((all) =>
                  all.map((x) =>
                    x.id === item.id
                      ? {
                          ...x,
                          uploading: false,
                          queued: false,
                          error: failure,
                        }
                      : x,
                  ),
                );
                return;
              }
            }
          } finally {
            finish();
          }
        })();
      });
    },
    [uploadPrefix, projectId, setItems],
  );
  const add = useCallback(
    (files: File[], uploadProjectId?: string) => {
      if (!files.length) return;
      const all = [
        ...readItems().map((i) => ({ size: i.asset?.size ?? i.file.size })),
        ...files,
      ];
      if (
        all.length > 10 ||
        all.some((f) => f.size > 100 * 1024 * 1024) ||
        all.reduce((s, f) => s + f.size, 0) > 100 * 1024 * 1024
      ) {
        setError(
          "最多 10 个文件，单文件 100 MiB，合计 100 MiB / Attachment limit exceeded",
        );
        return;
      }
      setError(null);
      const added: DraftMedia[] = files.map((file) => ({
        id: crypto.randomUUID(),
        file,
        uploading: true,
        queued: true,
        controller: new AbortController(),
      }));
      setItems([...readItems(), ...added]);
      for (const item of added) upload(item, uploadProjectId);
      for (const item of added) {
        if (getMediaAttachmentKind(item.file.type, item.file.name) !== "image")
          continue;
        void readImageIntrinsicSize(item.file).then((imageSize) => {
          if (!imageSize) return;
          item.imageSize = imageSize;
          setItems((all) =>
            all.map((x) => (x.id === item.id ? { ...x, imageSize } : x)),
          );
        });
      }
    },
    [upload, readItems, setItems, setError],
  );
  const addText = useCallback(
    (text: string, filename = pastedTextFilename()) => {
      if (!text) return;
      
      add([new File([text], filename, { type: "text/plain" })]);
    },
    [add],
  );
  const remove = useCallback(
    (id: string) => {
      const item = readItems().find((x) => x.id === id);
      item?.controller.abort();
      if (item?.asset && !item.retained)
        void runtimeMedia.remove(item.asset.id).catch(() => {});
      setItems((all) => all.filter((x) => x.id !== id));
      setError(null);
    },
    [readItems, setItems, setError],
  );
  const retry = useCallback(
    (id: string) => {
      const old = readItems().find((x) => x.id === id);
      if (!old) return;
      const item = {
        ...old,
        controller: new AbortController(),
        error: undefined,
        uploading: true,
        queued: true,
      };
      setItems((all) => all.map((x) => (x.id === id ? item : x)));
      upload(item);
    },
    [upload, readItems, setItems, setError],
  );
  



  const clear = useCallback(
    (ids?: string[]) => {
      const dropped = new Set(ids);
      for (const item of readItems())
        if (!ids || dropped.has(item.id)) item.controller.abort();
      setItems((all) => (ids ? all.filter((x) => !dropped.has(x.id)) : []));
      setError(null);
    },
    [readItems, setItems, setError],
  );
  const restore = useCallback(
    (restored: DraftMedia[]) => {
      for (const item of readItems()) item.controller.abort();
      setItems(restored);
      setError(null);
    },
    [readItems, setItems, setError],
  );
  



  const detach = useCallback(
    (ids?: string[]) => {
      const dropped = ids && new Set(ids);
      setItems((all) => (dropped ? all.filter((x) => !dropped.has(x.id)) : []));
      setError(null);
    },
    [setItems, setError],
  );
  

  const reattach = useCallback(
    (items: DraftMedia[]) => {
      if (!items.length) return;
      setItems((all) => [
        ...items.filter((item) => !all.some((x) => x.id === item.id)),
        ...all,
      ]);
    },
    [setItems],
  );
  

  const submitPayload = useCallback(
    (items: DraftMedia[] = readItems()): UploadedDraft => {
      const uploaded = items.filter((item) => item.asset || item.text);
      return {
        parts: toParts(uploaded),
        itemIds: uploaded.map((item) => item.id),
      };
    },
    [readItems],
  );
  






  const waitForUploads = useCallback(
    async (submitted: DraftMedia[] = readItems()): Promise<UploadedDraft> => {
      const wanted = new Set(submitted.map((item) => item.id));
      for (;;) {
        const pending = [...inflightUploads.entries()]
          .filter(([slot]) => slot.startsWith(uploadPrefix))
          .filter(([slot]) => wanted.has(slot.slice(uploadPrefix.length)))
          .map(([, promise]) => promise);
        if (!pending.length) break;
        await Promise.all(pending);
      }
      const failed = submitted.find((item) => item.error);
      if (failed)
        throw new Error(
          `附件上传失败，请重试或移除 / Attachment upload failed: ${failed.error}`,
        );
      return submitPayload(submitted);
    },
    [uploadPrefix, readItems, submitPayload],
  );
  
  const hasPendingUploads = useCallback(() => {
    for (const slot of inflightUploads.keys())
      if (slot.startsWith(uploadPrefix)) return true;
    return false;
  }, [uploadPrefix]);
  const parts: RuntimeContentPart[] = toParts(items);
  const partKey = JSON.stringify(parts);
  const changeRef = useRef(onPartsChange);
  changeRef.current = onPartsChange;
  




  const subscribeParts = useCallback(() => {
    changeRef.current?.(JSON.parse(partKey) as RuntimeContentPart[]);
    return noop;
  }, [partKey]);
  useSyncExternalStore(subscribeParts, () => partKey, () => partKey);
  return {
    items,
    parts,
    error,
    ready:
      !error &&
      items.every(
        (i) =>
          (i.text !== undefined || Boolean(i.asset)) &&
          !i.uploading &&
          !i.error,
      ),
    
    blocked: Boolean(error) || items.some((i) => Boolean(i.error)),
    
    uploading: items.some((i) => i.uploading),
    add,
    addText,
    remove,
    retry,
    clear,
    restore,
    detach,
    reattach,
    submitPayload,
    hasPendingUploads,
    waitForUploads,
  };
}
export type MediaDraft = ReturnType<typeof useMediaDraft>;
