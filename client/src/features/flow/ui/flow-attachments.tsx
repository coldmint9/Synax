import { useCallback, useState } from "react";
import { runtimeMedia } from "../../../adapters/transport/runtimeMedia";
import { useLocale } from "../../../shared/hooks/useLocale";
import { useNotificationStore } from "../../../shared/state/notificationStore";
import { Download } from "../../../shared/ui/icons";
import { MediaThumbnail } from "../../media/MediaThumbnail";
import type { FlowMessageAttachment } from "../data/flow-types";
import { groupFlowAttachments } from "./flow-attachment-groups";
import { IconFile } from "./flow-bits";


export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "";
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}









export function FlowAttachmentImage({ file }: { file: FlowMessageAttachment }) {
  return (
    <li className="flow-att--image">
      <MediaThumbnail assetId={file.assetId} alt={file.name} />
    </li>
  );
}









export function FlowAttachmentFile({ file }: { file: FlowMessageAttachment }) {
  const { t } = useLocale();
  const [busy, setBusy] = useState(false);
  const size = formatBytes(file.size);

  const save = useCallback(async () => {
    if (busy) return;
    setBusy(true);
    try {
      const blob = await runtimeMedia.blob(file.assetId);
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = file.name;
      anchor.rel = "noopener";
      anchor.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 0);
    } catch (error) {
      useNotificationStore.getState().push({
        type: "error",
        message: t("flowAttachmentDownloadFailed", { name: file.name }),
        ...(error instanceof Error ? { detail: error.message } : {}),
      });
    } finally {
      setBusy(false);
    }
  }, [busy, file.assetId, file.name, t]);

  return (
    <li>
      <button
        type="button"
        className="att att-open"
        data-state={busy ? "loading" : undefined}
        title={file.name}
        aria-label={
          busy
            ? t("flowAttachmentDownloading", { name: file.name })
            : t("flowAttachmentDownload", { name: file.name })
        }
        aria-busy={busy || undefined}
        onClick={() => void save()}
      >
        <IconFile />
        <b>{file.name}</b>
        {size && <small>{size}</small>}
        <Download className="att-download" size={12} aria-hidden="true" />
      </button>
    </li>
  );
}





export function FlowAttachments({
  attachments,
}: {
  attachments: readonly FlowMessageAttachment[];
}) {
  const { t } = useLocale();
  if (!attachments.length) return null;
  const { thumbnails, chips, hidden } = groupFlowAttachments(attachments);
  return (
    <div className="flow-atts-wrap">
      {thumbnails.length > 0 && (
        <ul className="flow-atts flow-atts-pictures" aria-label={t("flowAttachmentImages")}>
          {thumbnails.map((file, index) => (
            <FlowAttachmentImage key={`${file.assetId}-${index}`} file={file} />
          ))}
        </ul>
      )}
      {chips.length > 0 && (
        <ul className="flow-atts" aria-label={t("flowAttachments")}>
          {chips.map((file, index) => (
            <FlowAttachmentFile key={`${file.assetId}-${index}`} file={file} />
          ))}
        </ul>
      )}
      {hidden > 0 && (
        <p className="flow-atts-hidden">{t("flowAttachmentHidden", { count: hidden })}</p>
      )}
    </div>
  );
}
