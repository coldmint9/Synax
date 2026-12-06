import type { SessionStats } from "../../adapters/transport/agentRuntime";
import { useLocale } from "../../shared/hooks/useLocale";

const percent = (ratio: number | null | undefined) =>
  typeof ratio === "number" &&
  Number.isFinite(ratio) &&
  ratio >= 0 &&
  ratio <= 1
    ? `${(ratio * 100).toFixed(1)}%`
    : "—";

export function SessionCacheCard({ cache, usage, coverage }: Pick<SessionStats, "cache" | "usage" | "coverage">) {
  const { locale } = useLocale();
  const zh = locale === "zh";
  const latest = cache?.latest;
  const cacheMatched = coverage?.self.cacheMatched;
  const weightedCoverage = typeof cacheMatched === "number" && coverage
    ? { matched: cacheMatched, samples: coverage.self.requests }
    : cache?.session;
  const weightedRatio = usage?.self.cacheReadRatio;
  const rows = [
    {
      label: zh
        ? latest?.unit === "external-turn"
          ? "最近回合缓存率"
          : "最近一次缓存率"
        : "Latest cache hit rate",
      ratio: latest?.ratio,
    },
    {
      label: zh ? "平均缓存率（逐轮）" : "Average cache hit rate (per request)",
      ratio: cache?.session.ratio,
      summary: cache?.session,
    },
    {
      label: zh ? "缓存率（Token 加权）" : "Cache rate (token weighted)",
      ratio: weightedRatio === undefined ? cache?.session.weightedRatio : weightedRatio,
      summary: weightedCoverage,
    },
  ];
  return (
    <section
      aria-label={zh ? "API 缓存统计" : "API cache statistics"}
      className="space-y-1 text-[9px] text-muted-foreground"
    >
      {rows.map((row) => (
        <div
          key={row.label}
          className="flex items-center justify-between gap-2"
        >
          <span>{row.label}</span>
          <span className="tabular-nums text-foreground/80">
            {percent(row.ratio)}
            {row.summary && row.summary.matched < row.summary.samples && (
              <span className="ml-1 text-muted-foreground/60">
                {zh ? "部分数据" : "Partial"} {row.summary.matched}/{row.summary.samples}
              </span>
            )}
          </span>
        </div>
      ))}
    </section>
  );
}
