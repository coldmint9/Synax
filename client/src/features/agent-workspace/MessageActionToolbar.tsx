import { Tooltip } from "@/shared/ui/ui/Tooltip";
import { Button } from "@/shared/ui/ui/Button";
import { Check, Copy, Pencil } from "@/shared/ui/icons";
import { useCallback, useRef, useState } from "react";
import { copyTextToClipboard } from "../../adapters/electron/clipboard";
import { formatCompletionTimestamp } from "../../shared/lib/formatCompletionTimestamp";
import { useLocale } from "../../shared/hooks/useLocale";
import "./messageActions.css";

interface Props {
  role: "user" | "assistant";
  text: string;
  



  timestamp?: string | null;
  disabledReason?: string | null;
  busy?: boolean;
  onEdit?: () => void;
}
export function MessageActionToolbar({
  role,
  text,
  timestamp,
  disabledReason,
  busy,
  onEdit,
}: Props) {
  const { locale } = useLocale(),
    zh = locale === "zh";
  const stamp = formatCompletionTimestamp(timestamp);
  const [copyState, setCopyState] = useState<"idle" | "copied" | "failed">(
    "idle",
  );
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  
  
  const bindLifetime = useCallback((node: HTMLDivElement | null) => {
    if (!node) return;
    return () => {
      if (timer.current) clearTimeout(timer.current);
      timer.current = null;
    };
  }, []);
  const copy = async () => {
    if (timer.current) clearTimeout(timer.current);
    setCopyState((await copyTextToClipboard(text)) ? "copied" : "failed");
    timer.current = setTimeout(() => setCopyState("idle"), 1800);
  };
  const copyLabel =
    copyState === "copied" ? (zh ? "已复制" : "Copied") : zh ? "复制" : "Copy";
  const button = (
    id: string,
    label: string,
    icon: React.ReactNode,
    action?: () => void,
    disabled = false,
    reason?: string,
  ) => (
    <Tooltip delay={350} key={id} content={<>{disabled && reason ? reason : label}</>}>
      <Button
        aria-label={label}
        aria-disabled={disabled || undefined}
        iconOnly
        size="sm"
        variant="ghost"
        className="message-action-button"
        onClick={() => {
          if (!disabled) action?.();
        }}
      >
        {icon}
      </Button>
    </Tooltip>
  );
  return (
    <div
      ref={bindLifetime}
      className={`message-action-toolbar message-action-toolbar--${role}`}
      role="toolbar"
      aria-label={zh ? "消息操作" : "Message actions"}
    >
      {role === "user" && onEdit &&
        button(
          "edit",
          zh ? "编辑消息" : "Edit message",
          <Pencil size={15} />,
          onEdit,
          Boolean(disabledReason || busy || !onEdit),
          disabledReason || (busy
            ? (zh ? "正在处理消息操作" : "A message action is in progress")
            : (zh ? "此消息暂时无法编辑" : "This message cannot be edited yet")),
        )}
      {button(
        "copy",
        copyLabel,
        copyState === "copied" ? (
          <Check size={15} className="text-success" />
        ) : (
          <Copy size={15} />
        ),
        () => void copy(),
        !text,
        zh ? "没有可复制的文本" : "No text to copy",
      )}
      {stamp && (
        <time className="message-action-timestamp" dateTime={timestamp ?? undefined}>
          {stamp}
        </time>
      )}
      <span
        className="message-action-feedback sr-only"
        role="status"
        aria-live="polite"
      >
        {copyState === "copied"
          ? zh
            ? "已复制"
            : "Copied"
          : copyState === "failed"
            ? zh
              ? "复制失败，请手动选择文本"
              : "Copy failed. Select the text manually."
            : ""}
      </span>
    </div>
  );
}
