import { Tooltip } from "@/shared/ui/ui/Tooltip";
import { ToolbarBadge } from "./ToolbarBadge";
import type { GitUnpushedState } from "./useGitUnpushed";


const timeFormatters = new Map<string, Intl.DateTimeFormat>();

function formatSince(locale: string, since: string): string | null {
  const date = new Date(since);
  if (Number.isNaN(date.getTime())) return null;
  let formatter = timeFormatters.get(locale);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat(locale === "zh" ? "zh-CN" : "en-US", {
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    });
    timeFormatters.set(locale, formatter);
  }
  return formatter.format(date);
}





export function gitUnpushedDescription(
  unpushed: GitUnpushedState,
  locale: string,
): string | null {
  const time = unpushed.since ? formatSince(locale, unpushed.since) : null;
  const parts: string[] = [];
  if (unpushed.behind > 0) {
    parts.push(
      locale === "zh"
        ? `远端有 ${unpushed.behind} 个新提交`
        : `${unpushed.behind} new ${unpushed.behind === 1 ? "commit" : "commits"} on the remote`,
    );
  }
  if (unpushed.count > 0) {
    if (locale === "zh") {
      parts.push(
        time
          ? `${unpushed.count} 个提交未推送 · 最早提交 ${time}`
          : `${unpushed.count} 个提交未推送`,
      );
    } else {
      const noun = unpushed.count === 1 ? "commit" : "commits";
      parts.push(
        time
          ? `${unpushed.count} unpushed ${noun} · oldest ${time}`
          : `${unpushed.count} unpushed ${noun}`,
      );
    }
  }
  if (!parts.length) return null;
  return parts.join(" · ");
}





export function GitUnpushedBadge({
  unpushed,
  locale,
  onOpenSync,
}: {
  unpushed: GitUnpushedState;
  locale: string;
  
  onOpenSync?: () => void;
}) {
  const description = gitUnpushedDescription(unpushed, locale);
  if (!description) return null;
  const incoming = unpushed.behind > 0;
  const hint = onOpenSync
    ? locale === "zh"
      ? `${description} · 点击同步`
      : `${description} · click to sync`
    : description;
  return (
    <Tooltip content={hint}>
      <ToolbarBadge
        count={incoming ? unpushed.behind : unpushed.count}
        tone={incoming ? "accent" : "attention"}
        data-direction={incoming ? "in" : undefined}
        className="wh-tab__badge"
        onClick={(event) => {
          event.stopPropagation();
          onOpenSync?.();
        }}
      />
    </Tooltip>
  );
}
