import { Check, TriangleAlert } from "@/shared/ui/icons";
import type { ContextCompactionState } from "../../adapters/transport/agentRuntime";
import { useLocale } from "../../shared/hooks/useLocale";
import { StatusIndicator } from "../../shared/ui/StatusIndicator";
import "./contextCompaction.css";


export function ContextCompactionFeedback({
  state,
}: {
  state: ContextCompactionState;
}) {
  const zh = useLocale().locale === "zh";
  if (state.status === "running") {
    const progress =
      typeof state.progress === "number"
        ? Math.max(0, Math.min(100, state.progress))
        : undefined;
    return (
      <StatusIndicator active label={zh ? "正在压缩上下文" : "Compacting context"}>
        <div
          className="compaction-progress"
          role="progressbar"
          aria-label={zh ? "压缩进度" : "Compaction progress"}
          {...(progress === undefined
            ? {}
            : { "aria-valuemin": 0, "aria-valuemax": 100, "aria-valuenow": Math.round(progress) })}
        >
          <div
            className={
              progress === undefined
                ? "compaction-progress__fill"
                : "compaction-progress__fill compaction-progress__fill--value"
            }
            style={progress === undefined ? undefined : { width: `${progress}%` }}
            aria-hidden="true"
          />
        </div>
      </StatusIndicator>
    );
  }
  const failed = state.status === "failed";
  const label = failed
    ? zh
      ? "上下文压缩失败"
      : "Context compaction failed"
    : state.compacted
      ? zh
        ? state.checkpointId ? "此前上下文已压缩" : "上下文已压缩"
        : state.checkpointId ? "Earlier context compacted" : "Context compacted"
      : zh
        ? "上下文无需进一步压缩"
        : "No further context reduction";
  const Icon = failed ? TriangleAlert : Check;
  return (
    <StatusIndicator
      role={failed ? "alert" : "status"}
      tone={failed ? "danger" : "neutral"}
      icon={<Icon size={14} />}
      label={`${label}${failed && state.error ? `：${state.error}` : ""}`}
      description={!failed && state.compacted && state.checkpointId ? (
        <span>{zh ? "历史仍可查看，不再支持编辑、回滚或分叉" : "History remains readable; editing, rollback and forking are unavailable"}</span>
      ) : undefined}
      meta={!failed && state.compressedTokens !== undefined ? (
        <span
          className="tabular-nums"
          title={
            zh
              ? "压缩后的上下文 Token 本地估算"
              : "Local estimate of compacted context tokens"
          }
        >
          · {state.compressedTokens.toLocaleString()} tokens{" "}
          {zh ? "（估算）" : "(estimated)"}
        </span>
      ) : undefined}
    />
  );
}
