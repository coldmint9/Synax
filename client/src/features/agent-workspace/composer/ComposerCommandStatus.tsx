import { Check, TriangleAlert, X } from "@/shared/ui/icons";
import { LoadingIcon } from "@/shared/ui/ui/LoadingIcon";
import { formatTokenCount } from "../../../shared/lib/formatTokens";
import { useLocale } from "../../../shared/hooks/useLocale";
import type { ContextCompactionNotice } from "../state/agentSessionStore";
import "./composerCommandStatus.css";

interface Props {
  notice: ContextCompactionNotice;
  onDismiss: () => void;
  onRetry: () => void;
}





export function ComposerCommandStatus({ notice, onDismiss, onRetry }: Props) {
  const zh = useLocale().locale === "zh";
  const dismiss = (
    <button
      type="button"
      className="composer-command-status__close"
      aria-label={zh ? "关闭提示" : "Dismiss"}
      onClick={onDismiss}
    >
      <X size={12} aria-hidden="true" />
    </button>
  );

  if (notice.status === "running") {
    return (
      <div className="composer-command-status" data-tone="run" role="status">
        <LoadingIcon size={13} />
        <span className="composer-command-status__text">
          {zh ? "正在压缩上下文…" : "Compacting context…"}
          {typeof notice.progress === "number" ? ` ${Math.round(notice.progress)}%` : ""}
        </span>
      </div>
    );
  }

  if (notice.status === "failed") {
    return (
      <div className="composer-command-status" data-tone="error" role="alert">
        <TriangleAlert size={13} aria-hidden="true" />
        <span className="composer-command-status__text">
          {zh ? "压缩失败" : "Compaction failed"}
          {notice.error ? `：${notice.error}` : ""}
        </span>
        <button type="button" className="composer-command-status__action" onClick={onRetry}>
          {zh ? "重试" : "Retry"}
        </button>
        {dismiss}
      </div>
    );
  }

  return (
    <div className="composer-command-status" data-tone="done" role="status">
      <Check size={13} aria-hidden="true" />
      <span className="composer-command-status__text">
        {notice.compacted === false
          ? zh ? "上下文无需进一步压缩" : "No further context reduction"
          : zh ? "上下文已压缩" : "Context compacted"}
        {notice.compressedTokens !== undefined && (
          <span title={zh ? "上下文 Token 本地估算" : "Local context token estimate"}>
            {" · "}
            {notice.originalTokens !== undefined && `${formatTokenCount(notice.originalTokens)} → `}
            {formatTokenCount(notice.compressedTokens)} tokens
            {zh ? "（估算）" : " (estimated)"}
          </span>
        )}
        {(notice.messageCount ?? 0) > 0
          ? ` · ${notice.messageCount} ${zh ? "条消息" : "messages"}`
          : ""}
      </span>
      {dismiss}
    </div>
  );
}
