import type { StorageUpgradeSnapshot } from "../../adapters/transport/storageUpgrade";
import { useLocale } from "../../shared/hooks/useLocale";
import "./storageUpgrade.css";

const stages = {
  reading: ["读取旧会话", "Reading previous session"],
  payloads: ["写入内容文件", "Writing payloads"],
  writing: ["生成会话日志", "Writing session log"],
  verifying: ["校验会话日志", "Verifying session log"],
  projecting: ["生成会话列表", "Preparing session metadata"],
  publishing: ["保存会话", "Publishing session"],
} as const;

export function StorageUpgradeScreen({
  status,
  onRetry,
}: {
  status: StorageUpgradeSnapshot;
  onRetry: () => void;
}) {
  const { locale } = useLocale();
  const zh = locale === "zh";
  const failed = status.phase === "failed";
  const importing = status.phase === "importing";
  const total = Math.max(0, status.total);
  const done = Math.min(Math.max(0, status.done), total);
  const activity = status.activity;
  const stage = activity && stages[activity.stage]?.[zh ? 0 : 1];
  const barTotal = stage ? (activity?.total ?? 0) : total;
  const barDone = stage ? Math.min(activity?.processed ?? 0, barTotal) : done;
  const percent = barTotal > 0 ? (barDone / barTotal) * 100 : 0;

  return (
    <main className="storage-upgrade" aria-busy={!failed}>
      <div className="storage-upgrade__panel">
        <h1 className="storage-upgrade__title">
          {failed
            ? zh
              ? "升级没有完成"
              : "Upgrade did not finish"
            : importing
              ? zh
                ? "正在升级会话数据"
                : "Upgrading your sessions"
              : zh
                ? "正在启动"
                : "Starting"}
        </h1>
        {failed ? (
          <>
            <p className="storage-upgrade__description">
              {zh
                ? "会话数据还没有迁移完，为避免读到半份数据，应用不会继续进入。请重试；反复失败时请联系支持。"
                : "Your session data is not migrated yet. The app stays closed so it never reads a half copy. Try again, and contact support if it keeps failing."}
            </p>
            <button type="button" className="storage-upgrade__retry" onClick={onRetry}>
              {zh ? "重新尝试" : "Try again"}
            </button>
          </>
        ) : importing ? (
          <>
            <p className="storage-upgrade__description">
              {total > 0
                ? zh
                  ? `旧版本的 ${total} 个会话正在转换为新存储，已完成 ${done} 个。请保持应用开启，完成后会自动进入。`
                  : `${total} sessions from the previous version are being converted; ${done} are done. Keep the app open — it enters automatically when the upgrade finishes.`
                : zh
                  ? "正在把旧版本的会话转换为新存储。请保持应用开启，完成后会自动进入。"
                  : "Sessions from the previous version are being converted. Keep the app open — it enters automatically when the upgrade finishes."}
            </p>
            <div
              className="storage-upgrade__track"
              role="progressbar"
              aria-label={stage ?? (zh ? "升级进度" : "Upgrade progress")}
              {...(barTotal > 0
                ? { "aria-valuemin": 0, "aria-valuemax": barTotal, "aria-valuenow": barDone }
                : {})}
            >
              <div
                className={
                  barTotal > 0
                    ? "storage-upgrade__fill"
                    : "storage-upgrade__fill storage-upgrade__fill--indeterminate"
                }
                style={barTotal > 0 ? { width: `${percent}%` } : undefined}
              />
            </div>
            {stage && activity ? (
              <p className="storage-upgrade__counts" role="status">
                {stage}
                {barTotal > 0
                  ? ` · ${barDone.toLocaleString()} / ${barTotal.toLocaleString()}`
                  : activity.processed > 0
                    ? zh
                      ? ` · 已读取 ${activity.processed.toLocaleString()} 条记录`
                      : ` · ${activity.processed.toLocaleString()} records read`
                    : ""}
              </p>
            ) : null}
            {total > 0 ? (
              <p className="storage-upgrade__counts" role={stage ? undefined : "status"} aria-live={stage ? undefined : "polite"}>
                {done} / {total}
              </p>
            ) : null}
            {status.failed > 0 ? (
              <p className="storage-upgrade__note">
                {zh
                  ? `${status.failed} 个会话无法转换，会以“不可用”状态保留，不影响其余会话。`
                  : `${status.failed} sessions could not be converted; they stay as unavailable rows and do not block the rest.`}
              </p>
            ) : null}
          </>
        ) : (
          <div
            className="storage-upgrade__track"
            role="progressbar"
            aria-label={zh ? "正在启动" : "Starting"}
          >
            <div className="storage-upgrade__fill storage-upgrade__fill--indeterminate" />
          </div>
        )}
      </div>
    </main>
  );
}
