import { useSyncExternalStore, useState } from "react";
import { RotateCw, WifiOff } from "@/shared/ui/icons";
import type { LlmRetryState } from "../../adapters/transport/sessionLive";
import { useLocale } from "../../shared/hooks/useLocale";
import { secondSnapshot, subscribeSecond } from "../../shared/core/secondClock";
import { StatusIndicator } from "../../shared/ui/StatusIndicator";

export function RetryIndicator({ retry }: { retry: LlmRetryState }) {
  if (retry.phase === "recovered") return null;
  
  
  if (retry.phase === "exhausted")
    return <RetryStatus retry={retry} now={0} attemptStartedAt={0} />;
  return <RetryIndicatorLive retry={retry} />;
}

function RetryIndicatorLive({ retry }: { retry: LlmRetryState }) {
  const now = useSyncExternalStore(subscribeSecond, secondSnapshot, secondSnapshot);
  
  
  const attemptKey = `${retry.phase}:${retry.nextRetryAt ?? ""}`;
  const [attemptClock, setAttemptClock] = useState(() => ({ key: attemptKey, startedAt: now }));
  if (attemptClock.key !== attemptKey) {
    
    
    setAttemptClock({ key: attemptKey, startedAt: now });
  }
  const attemptStartedAt = attemptClock.key === attemptKey ? attemptClock.startedAt : now;
  return <RetryStatus retry={retry} now={now} attemptStartedAt={attemptStartedAt} />;
}

function RetryStatus({ retry, now, attemptStartedAt }: { retry: LlmRetryState; now: number; attemptStartedAt: number }) {
  const { locale } = useLocale();
  const zh = locale === "zh";
  const seconds = Math.max(
    0,
    Math.ceil(((retry.nextRetryAt ?? now) - now) / 1000),
  );
  const waited = Math.max(0, Math.floor((now - attemptStartedAt) / 1000));
  const reason =
    retry.reason === "network"
      ? zh
        ? "网络连接异常"
        : "Network connection issue"
      : retry.reason === "rate_limit"
        ? zh
          ? "上游请求限流"
          : "Upstream rate limited"
        : retry.reason === "refusal"
          ? zh
            ? "模型拒答，正在重试"
            : "Model refused, retrying"
          : zh
            ? "上游服务繁忙"
            : "Upstream service unavailable";
  const group =
    retry.reason === "network" && retry.group > 1
      ? zh
        ? `第 ${retry.group} 组 · `
        : `Group ${retry.group} · `
      : "";
  const count = retry.maxRetries > 0
    ? `${retry.attempt}/${retry.maxRetries}`
    : String(retry.attempt);
  const attempt = zh ? `${group}第 ${count} 次重试` : `${group}Retry ${count}`;
  const retrying = retry.phase === "retrying" || retry.nextRetryAt == null;
  const announcement = retry.phase === "exhausted"
    ? zh ? "重试失败" : "Retries exhausted"
    : retrying
      ? zh ? "正在重试" : "Retrying"
      : zh ? "等待自动重试" : "Waiting to retry automatically";
  const status =
    retry.phase === "group_wait"
      ? zh
        ? `${seconds} 秒后开始第 ${retry.group} 组重试`
        : `Group ${retry.group} starts in ${seconds}s`
      : retry.phase === "exhausted"
        ? zh
          ? `已重试 ${retry.maxRetries} 次，仍然失败`
          : `Failed after ${retry.maxRetries} retries`
        : retrying
          ? zh
            ? `${attempt} · 正在重试 · 已等待 ${waited} 秒`
            : `${attempt} · Retrying · waited ${waited}s`
          : seconds === 0
            ? zh
              ? `${attempt} · 即将重试…`
              : `${attempt} · Retrying shortly…`
            : zh
              ? `${attempt} · ${seconds} 秒后重试`
              : `${attempt} · Retrying in ${seconds}s`;
  const Icon = retry.reason === "network" ? WifiOff : RotateCw;
  return (
    <StatusIndicator
      data-testid="retry-indicator"
      active={retry.phase !== "exhausted"}
      tone={retry.phase === "exhausted" ? "danger" : "warning"}
      icon={<Icon size={14} />}
      label={reason}
      announcement={`${reason} · ${attempt} · ${announcement}`}
      description={<span className="tabular-nums">{status}</span>}
    >
      <details className="text-muted-foreground">
        <summary className="cursor-pointer">
          {zh ? "错误详情" : "Error details"}
        </summary>
        <p data-error-toast="off" role="alert" className="mt-1 whitespace-pre-wrap break-words">{retry.error}</p>
      </details>
    </StatusIndicator>
  );
}
