import { useCallback, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { Activity, RefreshCw } from "@/shared/ui/icons";
import { ArrowDownRight, ArrowUpRight, Wrench } from "lucide-react";
import {
  agentRuntimeApi,
  type GlobalAnalytics,
  type ProjectAnalytics,
  type ProjectAnalyticsSession,
  type SessionInvocationUsageResponse,
  type SessionStats,
} from "../../../adapters/transport/agentRuntime";
import { formatContextLimit, formatTokenCount } from "../../../shared/lib/formatTokens";
import { useLocale } from "../../../shared/hooks/useLocale";
import { useShellStore } from "../../../shared/state/shellStore";
import { SessionCacheCard } from "../../agent-workspace/SessionCacheCard";
import { SessionInvocationUsagePanel } from "../../agent-workspace/SessionInvocationUsagePanel";
import "./analyticsSettings.css";

const CATEGORY_STYLES = [
  { key: "messages", color: "var(--analytics-messages)" },
  { key: "tools", color: "var(--analytics-tools)" },
  { key: "mcp", color: "var(--analytics-mcp)" },
  { key: "skills", color: "var(--analytics-skills)" },
  { key: "system", color: "var(--analytics-system)" },
] as const;

const percent = (value: number | null) =>
  value === null || !Number.isFinite(value) ? "—" : `${value.toFixed(1)}%`;

const share = (value: number, total: number) =>
  total > 0 ? (value / total) * 100 : 0;

const formatDuration = (value: number, zh: boolean) => {
  const totalSeconds = Math.max(0, Math.floor(value / 1_000));
  const days = Math.floor(totalSeconds / 86_400);
  const hours = Math.floor((totalSeconds % 86_400) / 3_600);
  const minutes = Math.floor((totalSeconds % 3_600) / 60);
  const seconds = totalSeconds % 60;
  if (zh) {
    if (days) return `${days}天${hours}时`;
    if (hours) return `${hours}时${minutes}分`;
    if (minutes) return `${minutes}分${seconds}秒`;
    return `${seconds}秒`;
  }
  if (days) return `${days}d ${hours}h`;
  if (hours) return `${hours}h ${minutes}m`;
  if (minutes) return `${minutes}m ${seconds}s`;
  return `${seconds}s`;
};

const formatDateTime = (value: string | null, zh: boolean) =>
  value
    ? new Date(value).toLocaleString(zh ? "zh-CN" : "en-US", {
        month: "numeric",
        day: "numeric",
        hour: "2-digit",
        minute: "2-digit",
      })
    : "—";


const sessionPartitions = (totals: ProjectAnalytics["totals"], zh: boolean) =>
  [
    zh ? `${totals.activeSessions} 进行中` : `${totals.activeSessions} active`,
    (totals.archivedSessions ?? 0) > 0
      ? zh
        ? `${totals.archivedSessions} 已归档`
        : `${totals.archivedSessions} archived`
      : null,
    (totals.deletedSessions ?? 0) > 0
      ? zh
        ? `${totals.deletedSessions} 已删除`
        : `${totals.deletedSessions} deleted`
      : null,
  ]
    .filter(Boolean)
    .join(" · ");

function CompositionDonut({
  composition,
}: {
  composition: ProjectAnalytics["totals"]["composition"];
}) {
  const { locale } = useLocale();
  const zh = locale === "zh";
  const total = composition.total;
  const radius = 38;
  const circumference = 2 * Math.PI * radius;
  let offset = 0;
  const segments = CATEGORY_STYLES.flatMap((category) => {
    const value = composition[category.key];
    if (value <= 0 || total <= 0) return [];
    const length = (value / total) * circumference;
    const segment = { ...category, value, length, offset };
    offset += length;
    return [segment];
  });
  const labels: Record<string, [string, string]> = {
    messages: ["消息", "Messages"],
    tools: ["工具", "Tools"],
    mcp: ["MCP", "MCP"],
    skills: ["技能", "Skills"],
    system: ["系统提示词", "System prompt"],
  };
  return (
    <div className="analytics-donut">
      <svg viewBox="0 0 100 100" role="img" aria-label={zh ? "上下文分类占比" : "Context composition"}>
        <circle
          cx="50"
          cy="50"
          r={radius}
          fill="none"
          strokeWidth="10"
          className="analytics-donut__track"
        />
        {segments.map((segment) => (
          <circle
            key={segment.key}
            cx="50"
            cy="50"
            r={radius}
            fill="none"
            stroke={segment.color}
            strokeWidth="10"
            strokeDasharray={`${segment.length} ${circumference}`}
            strokeDashoffset={-segment.offset}
            transform="rotate(-90 50 50)"
          />
        ))}
      </svg>
      <div className="analytics-donut__center">
        <span>{zh ? "合计" : "Total"}</span>
        <strong>{formatTokenCount(total)}</strong>
      </div>
      <ul className="analytics-legend">
        {CATEGORY_STYLES.map((category) => {
          const value = composition[category.key];
          return (
            <li key={category.key}>
              <span className="analytics-legend__dot" style={{ background: category.color }} />
              <span className="analytics-legend__label">
                {zh ? labels[category.key][0] : labels[category.key][1]}
              </span>
              <span className="analytics-legend__value">{formatTokenCount(value)}</span>
              <span className="analytics-legend__share">{share(value, total).toFixed(1)}%</span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function Kpi({
  label,
  value,
  hint,
  trend,
}: {
  label: string;
  value: string;
  hint?: string;
  trend?: "up" | "down";
}) {
  return (
    <div className="analytics-kpi">
      <span className="analytics-kpi__label">{label}</span>
      <strong className="analytics-kpi__value">
        {value}
        {trend === "up" && <ArrowUpRight size={13} aria-hidden />}
        {trend === "down" && <ArrowDownRight size={13} aria-hidden />}
      </strong>
      {hint && <span className="analytics-kpi__hint">{hint}</span>}
    </div>
  );
}

function SessionStatus({ status }: { status: ProjectAnalyticsSession["status"] }) {
  const { locale } = useLocale();
  const zh = locale === "zh";
  const labels: Record<string, string> = zh
    ? {
        idle: "空闲",
        running: "运行中",
        queued: "排队中",
        waiting_permission: "待确认",
        waiting_input: "待输入",
        stopping: "停止中",
        paused: "已暂停",
        completed: "已完成",
        failed: "失败",
        interrupted: "已中断",
        cancelled: "已取消",
      }
    : {
        idle: "Idle",
        running: "Running",
        queued: "Queued",
        waiting_permission: "Approval",
        waiting_input: "Input",
        stopping: "Stopping",
        paused: "Paused",
        completed: "Completed",
        failed: "Failed",
        interrupted: "Interrupted",
        cancelled: "Cancelled",
      };
  return (
    <span className="analytics-status" data-status={status}>
      <span className="analytics-status__dot" aria-hidden />
      {labels[status] ?? status}
    </span>
  );
}

function sessionCacheLabel(usage: NonNullable<ProjectAnalyticsSession["analytics"]>["usage"] | undefined) {
  if (!usage) return "—";
  const { input = 0, read = 0, requests: recorded = 0 } = usage.matchedCache ?? {};
  const ratio = percent(input > 0 && read <= input ? (read / input) * 100 : null);
  return recorded < usage.requests ? `${ratio} · ${recorded}/${usage.requests}` : ratio;
}

function SessionUsageBars({
  row,
  maxContext,
}: {
  row: ProjectAnalyticsSession;
  maxContext: number;
}) {
  const context = row.context;
  const limit = context?.limit ?? 0;
  const used = context?.total ?? 0;
  const percentUsed = context?.percent;
  const tone =
    percentUsed === null || percentUsed === undefined
      ? "normal"
      : percentUsed >= 85
        ? "danger"
        : percentUsed >= 70
          ? "warning"
          : "normal";
  return (
    <div className="analytics-session-usage">
      <div className="analytics-session-usage__track">
        <span
          data-tone={tone}
          style={{
            width: `${limit > 0 ? Math.min(100, (used / limit) * 100) : share(used, maxContext)}%`,
          }}
        />
      </div>
      <span className="analytics-session-usage__label">
        {context
          ? `${formatTokenCount(used)}${limit ? ` / ${formatContextLimit(limit)}` : ""}`
          : "—"}
      </span>
    </div>
  );
}

interface AnalyticsState {
  readonly data: GlobalAnalytics | null;
  readonly loading: boolean;
  readonly error: string | null;
  readonly detail: {
    stats: SessionStats;
    usage: SessionInvocationUsageResponse;
  } | null;
  readonly detailLoading: boolean;
}

const INITIAL_ANALYTICS: AnalyticsState = Object.freeze({
  data: null,
  loading: false,
  error: null,
  detail: null,
  detailLoading: false,
});

const BACKFILL_REFRESH_MS = 5_000;
const MAX_BACKFILL_REFRESH_MS = 30_000;

interface AnalyticsStore {
  subscribe(listener: () => void): () => void;
  getSnapshot(): AnalyticsState;
  load(): void;
  loadDetail(sessionId: string): void;
  clearDetail(): void;
}








function createAnalyticsStore(): AnalyticsStore {
  let snapshot = INITIAL_ANALYTICS;
  let globalGeneration = 0;
  let detailGeneration = 0;
  let backfillTimer: ReturnType<typeof setTimeout> | null = null;
  let backfillPending: number | null = null;
  let backfillDelay = BACKFILL_REFRESH_MS;
  const listeners = new Set<() => void>();

  const publish = (patch: Partial<AnalyticsState>) => {
    const next = { ...snapshot, ...patch };
    if (
      next.data === snapshot.data &&
      next.loading === snapshot.loading &&
      next.error === snapshot.error &&
      next.detail === snapshot.detail &&
      next.detailLoading === snapshot.detailLoading
    )
      return;
    snapshot = next;
    for (const listener of [...listeners]) listener();
  };

  const clearBackfill = () => {
    if (backfillTimer === null) return;
    clearTimeout(backfillTimer);
    backfillTimer = null;
  };

  function scheduleBackfill(pending: number | undefined) {
    if (!pending) {
      backfillPending = null;
      backfillDelay = BACKFILL_REFRESH_MS;
      clearBackfill();
      return;
    }
    if (pending === backfillPending && backfillTimer !== null) return;
    backfillDelay = pending === backfillPending
      ? Math.min(backfillDelay * 2, MAX_BACKFILL_REFRESH_MS)
      : BACKFILL_REFRESH_MS;
    backfillPending = pending;
    clearBackfill();
    backfillTimer = setTimeout(() => {
      backfillTimer = null;
      void load();
    }, backfillDelay);
  }

  async function load(): Promise<void> {
    const token = ++globalGeneration;
    publish({ loading: true });
    try {
      const next = await agentRuntimeApi.getGlobalAnalytics();
      if (listeners.size === 0 || token !== globalGeneration) return;
      publish({ data: next, error: null });
      scheduleBackfill(next.pendingBackfill);
    } catch (cause) {
      if (listeners.size === 0 || token !== globalGeneration) return;
      publish({ error: cause instanceof Error ? cause.message : String(cause) });
      scheduleBackfill(snapshot.data?.pendingBackfill);
    } finally {
      if (listeners.size > 0 && token === globalGeneration)
        publish({ loading: false });
    }
  }

  async function loadDetail(sessionId: string): Promise<void> {
    const token = ++detailGeneration;
    publish({ detail: null, detailLoading: true });
    try {
      const [stats, usage] = await Promise.all([
        agentRuntimeApi.getSessionStats(sessionId),
        agentRuntimeApi.getSessionInvocationUsage(sessionId),
      ]);
      if (listeners.size === 0 || token !== detailGeneration) return;
      publish({ detail: { stats, usage } });
    } catch (cause) {
      if (listeners.size === 0 || token !== detailGeneration) return;
      publish({ error: cause instanceof Error ? cause.message : String(cause) });
    } finally {
      if (listeners.size > 0 && token === detailGeneration)
        publish({ detailLoading: false });
    }
  }

  return {
    getSnapshot: () => snapshot,
    load,
    loadDetail,
    clearDetail() {
      detailGeneration += 1;
      publish({ detail: null, detailLoading: false });
    },
    subscribe(listener) {
      listeners.add(listener);
      if (listeners.size === 1) load();
      return () => {
        listeners.delete(listener);
        if (listeners.size > 0) return;
        globalGeneration += 1;
        detailGeneration += 1;
        clearBackfill();
        backfillPending = null;
        backfillDelay = BACKFILL_REFRESH_MS;
      };
    },
  };
}

export function AnalyticsSettings() {
  const { locale } = useLocale();
  const zh = locale === "zh";
  const projects = useShellStore((state) => state.projects);
  const storeRef = useRef<AnalyticsStore | null>(null);
  if (storeRef.current === null) storeRef.current = createAnalyticsStore();
  const store = storeRef.current;
  const { data, loading, error, detail, detailLoading } = useSyncExternalStore(
    store.subscribe,
    store.getSnapshot,
    store.getSnapshot,
  );
  
  const [workspaceId, setWorkspaceId] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const workspaceName = useCallback(
    (id: string) => projects.find((project) => project.id === id)?.name ?? id,
    [projects],
  );

  
  const scope = useMemo(() => {
    if (!data) return null;
    const picked = workspaceId
      ? data.workspaces.find((item) => item.projectId === workspaceId)
      : undefined;
    return (
      picked ?? {
        totals: data.totals,
        models: data.models,
        tools: data.tools,
        groups: data.groups,
      }
    );
  }, [data, workspaceId]);

  const sessions = useMemo(
    () =>
      (data?.sessions ?? []).filter(
        (session) => !workspaceId || session.projectId === workspaceId,
      ),
    [data, workspaceId],
  );

  const selected = useMemo(
    () => data?.sessions.find((session) => session.id === selectedId) ?? null,
    [data, selectedId],
  );
  const maxContext = useMemo(
    () => Math.max(1, ...sessions.map((session) => session.context?.total ?? 0)),
    [sessions],
  );
  const maxModelTotal = useMemo(
    () => Math.max(1, ...(scope?.models.map((model) => model.total) ?? [])),
    [scope],
  );
  const maxToolCalls = useMemo(
    () => Math.max(1, ...(scope?.tools.map((tool) => tool.calls) ?? [])),
    [scope],
  );

  return (
    <div className="analytics-page">
      <header className="analytics-header">
        <h2>{zh ? "数据统计" : "Analytics"}</h2>
        <div className="analytics-header__actions">
          {data && (
            <span className="analytics-header__time">
              {zh ? "更新于 " : "Updated "}
              {new Date(data.generatedAt).toLocaleTimeString(zh ? "zh-CN" : "en-US", {
                hour: "2-digit",
                minute: "2-digit",
                second: "2-digit",
              })}
            </span>
          )}
          <button
            type="button"
            className="analytics-refresh"
            onClick={() => store.load()}
            disabled={loading}
            aria-label={zh ? "刷新统计" : "Refresh analytics"}
          >
            <RefreshCw size={14} className={loading ? "animate-spin" : ""} />
          </button>
        </div>
      </header>

      {error && <p className="analytics-error" role="alert">{error}</p>}
      {!data && loading && (
        <p className="analytics-empty" role="status">
          {zh ? "正在汇总统计数据…" : "Aggregating analytics…"}
        </p>
      )}
      {data?.pendingBackfill ? (
        <p className="analytics-pending" role="status">
          {zh
            ? `正在为 ${data.pendingBackfill} 个历史会话建立增量统计，完成后会自动刷新。`
            : `Mirroring ${data.pendingBackfill} legacy sessions. This page refreshes automatically.`}
        </p>
      ) : null}

      {data && scope && (
        <>
          <section
            className="analytics-workspaces"
            aria-label={zh ? "按工作区分组" : "Grouped by workspace"}
          >
            <div className="analytics-workspaces__list">
              <button
                type="button"
                className={`analytics-workspace${workspaceId === null ? " is-active" : ""}`}
                aria-pressed={workspaceId === null}
                onClick={() => {
                  
                  
                  if (workspaceId === null) return;
                  setWorkspaceId(null);
                  setSelectedId(null);
                  store.clearDetail();
                }}
              >
                <span className="analytics-workspace__name">
                  {zh ? "全部工作区" : "All workspaces"}
                </span>
                <span className="analytics-workspace__facts">
                  <span>{data.totals.sessions} {zh ? "会话" : "sessions"}</span>
                  <span>{formatDuration(data.totals.durationMs, zh)}</span>
                  <span>{formatTokenCount(data.totals.tokens.total)}</span>
                  <span>{percent(data.totals.context.percent)}</span>
                </span>
              </button>
              {data.workspaces.map((workspace) => (
                <button
                  key={workspace.projectId}
                  type="button"
                  className={`analytics-workspace${workspaceId === workspace.projectId ? " is-active" : ""}`}
                  aria-pressed={workspaceId === workspace.projectId}
                  onClick={() => {
                    setWorkspaceId(
                      workspaceId === workspace.projectId
                        ? null
                        : workspace.projectId,
                    );
                    setSelectedId(null);
                    store.clearDetail();
                  }}
                >
                  <span className="analytics-workspace__name">
                    {workspaceName(workspace.projectId)}
                  </span>
                  <span className="analytics-workspace__facts">
                    <span>{workspace.totals.sessions} {zh ? "会话" : "sessions"}</span>
                    <span>{formatDuration(workspace.totals.durationMs, zh)}</span>
                    <span>{formatTokenCount(workspace.totals.tokens.total)}</span>
                    <span>{percent(workspace.totals.context.percent)}</span>
                  </span>
                  <span className="analytics-workspace__track" aria-hidden>
                    <span
                      style={{
                        width: `${share(workspace.totals.sessions, data.totals.sessions)}%`,
                      }}
                    />
                  </span>
                </button>
              ))}
            </div>
          </section>

          <section className="analytics-kpis" aria-label={zh ? "总览" : "Overview"}>
            <Kpi
              label={zh ? "会话" : "Sessions"}
              value={String(scope.totals.sessions)}
              hint={sessionPartitions(scope.totals, zh)}
            />
            <Kpi
              label={zh ? "累计用时" : "Total duration"}
              value={formatDuration(scope.totals.durationMs, zh)}
              hint={zh ? "已完成步骤的执行用时" : "Completed-step execution time"}
            />
            <Kpi
              label={zh ? "用户输入" : "User inputs"}
              value={String(scope.totals.userInputs)}
              hint={zh ? "不含系统注入" : "System injections excluded"}
            />
            <Kpi
              label={zh ? "上下文占用" : "Context usage"}
              value={percent(scope.totals.context.percent)}
              hint={
                scope.totals.context.windowTokens > 0
                  ? `${formatTokenCount(scope.totals.context.totalTokens)} / ${formatContextLimit(scope.totals.context.windowTokens)}`
                  : zh
                    ? "暂无测量"
                    : "No measurements"
              }
            />
            <Kpi
              label={zh ? "Token 用量" : "Tokens"}
              value={formatTokenCount(scope.totals.tokens.total)}
              hint={zh
                ? `输入 ${formatTokenCount(scope.totals.tokens.input)} · 输出 ${formatTokenCount(scope.totals.tokens.output)}`
                : `In ${formatTokenCount(scope.totals.tokens.input)} · Out ${formatTokenCount(scope.totals.tokens.output)}`}
            />
            <Kpi
              label={zh ? "工具调用" : "Tool calls"}
              value={String(scope.totals.toolCalls)}
              hint={zh
                ? `${scope.totals.steps} 轮 · ${scope.totals.completedRuns} 次完成`
                : `${scope.totals.steps} rounds · ${scope.totals.completedRuns} completed`}
            />
            <Kpi
              label={zh ? "缓存命中" : "Cache hit"}
              value={percent(
                scope.totals.cache.ratio === null
                  ? null
                  : scope.totals.cache.ratio * 100,
              )}
              hint={zh
                ? `${formatTokenCount(scope.totals.cache.cacheReadTokens)} 缓存读取 · ${scope.totals.cache.recorded ?? 0}/${scope.totals.cache.requests ?? 0} 次已计量`
                : `${formatTokenCount(scope.totals.cache.cacheReadTokens)} cache read · ${scope.totals.cache.recorded ?? 0}/${scope.totals.cache.requests ?? 0} measured`}
            />
          </section>

          <div className="analytics-grid">
            <section className="analytics-card analytics-card--composition">
              <div className="analytics-card__head">
                <h3>{zh ? "上下文构成" : "Context composition"}</h3>
                <span>
                  {zh
                    ? `${scope.totals.context.measuredSessions} 个会话已测量`
                    : `${scope.totals.context.measuredSessions} measured sessions`}
                </span>
              </div>
              {scope.totals.composition.total > 0 ? (
                <CompositionDonut composition={scope.totals.composition} />
              ) : (
                <p className="analytics-empty analytics-empty--inline">
                  {zh ? "暂无上下文测量数据" : "No context measurements yet"}
                </p>
              )}
            </section>

            <section className="analytics-card">
              <div className="analytics-card__head">
                <h3>{zh ? "模型分布" : "Model distribution"}</h3>
                <span>{scope.models.length}</span>
              </div>
              {scope.models.length === 0 ? (
                <p className="analytics-empty analytics-empty--inline">
                  {zh ? "暂无模型用量" : "No model usage yet"}
                </p>
              ) : (
                <ul className="analytics-bars">
                  {scope.models.slice(0, 8).map((model) => (
                    <li key={model.model}>
                      <div className="analytics-bars__label">
                        <span>{model.model === "unknown" ? (zh ? "未标注" : "Unknown") : model.model}</span>
                        <span>
                          {formatTokenCount(model.total)} · {model.steps} {zh ? "轮" : "steps"}
                        </span>
                      </div>
                      <div className="analytics-bars__track">
                        <span
                          style={{
                            width: `${share(model.total, maxModelTotal)}%`,
                          }}
                        />
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </section>

            <section className="analytics-card">
              <div className="analytics-card__head">
                <h3>{zh ? "工具调用分布" : "Tool usage"}</h3>
                <span><Wrench size={12} aria-hidden /> {scope.totals.toolCalls}</span>
              </div>
              {scope.tools.length === 0 ? (
                <p className="analytics-empty analytics-empty--inline">
                  {zh ? "暂无工具调用" : "No tool calls yet"}
                </p>
              ) : (
                <ul className="analytics-bars analytics-bars--tools">
                  {scope.tools.map((tool) => (
                    <li key={tool.toolId}>
                      <div className="analytics-bars__label">
                        <span title={tool.toolId}>{tool.toolId}</span>
                        <span>{tool.calls}</span>
                      </div>
                      <div className="analytics-bars__track">
                        <span
                          style={{ width: `${share(tool.calls, maxToolCalls)}%` }}
                        />
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </section>

            <section className="analytics-card analytics-card--groups">
              <div className="analytics-card__head">
                <h3>{zh ? "会话分组" : "Session groups"}</h3>
                <span>{scope.groups.length}</span>
              </div>
              {scope.groups.length === 0 ? (
                <p className="analytics-empty analytics-empty--inline">
                  {zh ? "暂无会话分组" : "No session groups yet"}
                </p>
              ) : (
                <ul className="analytics-bars analytics-bars--groups">
                  {scope.groups.map((group) => (
                    <li key={group.sessionGroup ?? "uncategorized"}>
                      <div className="analytics-bars__label">
                        <span>{group.sessionGroup ?? (zh ? "未分类" : "Uncategorized")}</span>
                        <span>
                          {group.sessions} · {formatTokenCount(group.tokens.total)}
                        </span>
                      </div>
                      <div className="analytics-bars__track">
                        <span
                          style={{
                            width: `${share(group.sessions, scope.totals.sessions)}%`,
                          }}
                        />
                      </div>
                      <div className="analytics-group__facts">
                        <span>{formatDuration(group.durationMs, zh)}</span>
                        <span>{group.userInputs} {zh ? "次输入" : "inputs"}</span>
                        <span>{group.toolCalls} {zh ? "次工具" : "tools"}</span>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </div>

          <section className="analytics-card analytics-sessions">
            <div className="analytics-card__head">
              <h3>{zh ? "会话明细" : "Sessions"}</h3>
              <span><Activity size={12} aria-hidden /> {sessions.length}</span>
            </div>
            <div className="analytics-table" role="table" aria-label={zh ? "会话明细" : "Session details"}>
              <div className="analytics-table__row analytics-table__row--head" role="row">
                <span role="columnheader">{zh ? "会话" : "Session"}</span>
                <span role="columnheader">{zh ? "状态" : "Status"}</span>
                <span role="columnheader">{zh ? "分组" : "Group"}</span>
                <span role="columnheader">{zh ? "上下文" : "Context"}</span>
                <span role="columnheader">{zh ? "轮次" : "Rounds"}</span>
                <span role="columnheader">{zh ? "工具" : "Tools"}</span>
                <span role="columnheader">{zh ? "缓存" : "Cache"}</span>
                <span role="columnheader">{zh ? "用时" : "Duration"}</span>
                <span role="columnheader">{zh ? "输入" : "Inputs"}</span>
                <span role="columnheader">{zh ? "工作区" : "Workspace"}</span>
              </div>
              {sessions.map((row) => (
                <button
                  type="button"
                  key={row.id}
                  role="row"
                  className={`analytics-table__row${selectedId === row.id ? " is-selected" : ""}`}
                  onClick={() => {
                    if (selectedId === row.id) {
                      setSelectedId(null);
                      store.clearDetail();
                    } else {
                      setSelectedId(row.id);
                      store.loadDetail(row.id);
                    }
                  }}
                  aria-expanded={selectedId === row.id}
                >
                  <span role="cell" className="analytics-table__session">
                    <span className="analytics-table__title">{row.title}</span>
                    <span className="analytics-table__meta">
                      {row.parentSessionId ? (zh ? "子代理 · " : "Subagent · ") : ""}
                      {row.flowEpoch && (zh ? `第 ${row.flowEpoch} 段 · ` : `Session ${row.flowEpoch} · `)}
                      {row.model === "unknown" ? (zh ? "未标注模型" : "Unknown model") : row.model ?? (zh ? "无模型" : "No model")}
                    </span>
                  </span>
                  <span role="cell"><SessionStatus status={row.status} /></span>
                  <span role="cell" className="analytics-table__group">
                    {row.sessionGroup ?? (zh ? "未分类" : "Uncategorized")}
                  </span>
                  <span role="cell">
                    <SessionUsageBars row={row} maxContext={maxContext} />
                  </span>
                  <span role="cell" className="analytics-table__number">{row.analytics?.steps ?? "—"}</span>
                  <span role="cell" className="analytics-table__number">{row.analytics?.toolCalls ?? "—"}</span>
                  <span role="cell" className="analytics-table__number">
                    {sessionCacheLabel(row.analytics?.usage)}
                  </span>
                  <span role="cell" className="analytics-table__number">
                    {formatDuration(row.durationMs, zh)}
                  </span>
                  <span role="cell" className="analytics-table__number">{row.userInputCount}</span>
                  <span role="cell" className="analytics-table__workspace">
                    {workspaceName(row.projectId)}
                  </span>
                </button>
              ))}
              {sessions.length === 0 && (
                <p className="analytics-empty analytics-empty--inline">
                  {zh ? "还没有会话" : "No sessions yet"}
                </p>
              )}
            </div>
          </section>

          {selected && (
            <section className="analytics-card analytics-detail" aria-label={zh ? "会话统计详情" : "Session analytics detail"}>
              <div className="analytics-card__head">
                <h3>{selected.title}</h3>
                <SessionStatus status={selected.status} />
              </div>
              {detailLoading ? (
                <p className="analytics-empty analytics-empty--inline" role="status">
                  {zh ? "正在读取会话统计…" : "Loading session statistics…"}
                </p>
              ) : detail ? (
                <div className="analytics-detail__grid">
                  <div className="analytics-detail__section">
                    <h4>{zh ? "运行概况" : "Runtime"}</h4>
                    <dl className="analytics-detail__facts">
                      <div><dt>{zh ? "运行轮次" : "Rounds"}</dt><dd>{detail.stats.roundCount ?? "—"}</dd></div>
                      <div><dt>{zh ? "平均每轮步数" : "Steps per run"}</dt><dd>{detail.stats.averageStepsPerCompletedRun?.toFixed(1) ?? "—"}</dd></div>
                      <div><dt>{zh ? "工具调用" : "Tool calls"}</dt><dd>{detail.usage.totalCalls ?? detail.stats.toolCallCount ?? "—"}</dd></div>
                      <div><dt>{zh ? "创建时间" : "Created"}</dt><dd>{formatDateTime(selected.createdAt, zh)}</dd></div>
                      <div><dt>{zh ? "完成时间" : "Completed"}</dt><dd>{formatDateTime(selected.completedAt, zh)}</dd></div>
                      <div><dt>{zh ? "累计用时" : "Duration"}</dt><dd>{formatDuration(selected.durationMs, zh)}</dd></div>
                      <div><dt>{zh ? "用户输入" : "User inputs"}</dt><dd>{selected.userInputCount}</dd></div>
                      <div><dt>{zh ? "输入 Token" : "Input tokens"}</dt><dd>{formatTokenCount(detail.stats.usage?.self.input ?? 0)}</dd></div>
                      <div><dt>{zh ? "输出 Token" : "Output tokens"}</dt><dd>{formatTokenCount(detail.stats.usage?.self.output ?? 0)}</dd></div>
                      <div><dt>{zh ? "上下文" : "Context"}</dt><dd>
                        {selected.context
                          ? `${formatTokenCount(selected.context.total)}${selected.context.limit ? ` / ${formatContextLimit(selected.context.limit)}` : ""} · ${percent(selected.context.percent)}`
                          : "—"}
                      </dd></div>
                    </dl>
                    <SessionCacheCard cache={detail.stats.cache} usage={detail.stats.usage} coverage={detail.stats.coverage} />
                  </div>
                  <div className="analytics-detail__section analytics-detail__section--scroll">
                    <h4>{zh ? "调用分布" : "Invocations"}</h4>
                    <SessionInvocationUsagePanel usage={detail.usage} />
                  </div>
                </div>
              ) : (
                <p className="analytics-empty analytics-empty--inline">
                  {zh ? "暂无统计数据" : "No statistics available"}
                </p>
              )}
            </section>
          )}
        </>
      )}
    </div>
  );
}
