import type { MigrationSnapshot } from "../../../../services/local-node/infrastructure/runtime/v2-migration/contracts";
import { useLocale } from "../../shared/hooks/useLocale";
import "./dataMigration.css";

function formatBytes(bytes: number): string {
  if (bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value >= 10 || unit === 0 ? Math.round(value) : value.toFixed(1)} ${units[unit]}`;
}

function progressPercent(migration: MigrationSnapshot): number {
  if (migration.state === "done") return 100;
  if (migration.bytes.total > 0) {
    return Math.min(
      99,
      Math.floor((migration.bytes.copied / migration.bytes.total) * 100),
    );
  }
  if (migration.files.total > 0) {
    return Math.min(
      99,
      Math.floor((migration.files.copied / migration.files.total) * 100),
    );
  }
  return 0;
}

const STAGE_COPY = {
  zh: {
    idle: "准备中",
    scan: "统计需要迁移的数据",
    prepare: "准备 v3 数据目录",
    copy: "复制数据",
    verify: "校验复制结果",
    done: "迁移完成，正在重启",
  },
  en: {
    idle: "Preparing",
    scan: "Measuring data",
    prepare: "Preparing v3 data directory",
    copy: "Copying data",
    verify: "Verifying the copy",
    done: "Done, restarting",
  },
} as const;

export interface DataMigrationScreenProps {
  migration: MigrationSnapshot;
  onStart: () => void;
  onRetry: () => void;
}








export function DataMigrationScreen({ migration, onStart, onRetry }: DataMigrationScreenProps) {
  const { locale } = useLocale();
  const zh = locale === "zh";
  const copy = STAGE_COPY[zh ? "zh" : "en"];
  const percent = progressPercent(migration);
  const failed = migration.state === "failed";
  const stage = copy[migration.stage] ?? copy.idle;

  if (migration.state === "pending")
    return (
      <main className="data-migration">
        <section className="data-migration__panel">
          <h1 className="data-migration__title">
            {zh ? "升级数据存储" : "Upgrade data storage"}
          </h1>
          <p className="data-migration__stage">
            {zh
              ? "发现上一版本的数据，需要迁移到新的存储目录。"
              : "Data from the previous version needs to move to the new store."}
          </p>
          <dl className="data-migration__counts">
            <div>
              <dt>{zh ? "会话" : "Sessions"}</dt>
              <dd>{migration.entries.total}</dd>
            </div>
            <div>
              <dt>{zh ? "文件" : "Files"}</dt>
              <dd>{migration.files.total}</dd>
            </div>
            <div>
              <dt>{zh ? "数据量" : "Size"}</dt>
              <dd>{formatBytes(migration.bytes.total)}</dd>
            </div>
          </dl>
          <p className="data-migration__note">
            {zh
              ? "只会写入新目录，旧数据保持原样。迁移完成后应用会自动重启。"
              : "Only the new directory is written and the old data stays as it is. The app restarts when the migration finishes."}
          </p>
          <button type="button" className="data-migration__start" onClick={onStart}>
            {zh ? "开始迁移" : "Start migration"}
          </button>
        </section>
      </main>
    );

  return (
    <main className="data-migration" aria-busy={!failed}>
      <section className="data-migration__panel">
        <h1 className="data-migration__title">
          {zh ? "正在迁移数据到 v3" : "Migrating data to v3"}
        </h1>
        <p className="data-migration__stage" role="status" aria-live="polite">
          {stage}
        </p>
        <div
          className="data-migration__track"
          role="progressbar"
          aria-label={zh ? "迁移进度" : "Migration progress"}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={percent}
        >
          <div className="data-migration__fill" style={{ width: `${percent}%` }} />
        </div>
        <dl className="data-migration__counts">
          <div>
            <dt>{zh ? "会话" : "Sessions"}</dt>
            <dd>
              {migration.entries.copied} / {migration.entries.total}
            </dd>
          </div>
          <div>
            <dt>{zh ? "文件" : "Files"}</dt>
            <dd>
              {migration.files.copied} / {migration.files.total}
            </dd>
          </div>
          <div>
            <dt>{zh ? "数据量" : "Size"}</dt>
            <dd>
              {formatBytes(migration.bytes.copied)} / {formatBytes(migration.bytes.total)}
            </dd>
          </div>
        </dl>
        {failed ? (
          <div className="data-migration__failure">
            <p role="alert">{migration.error ?? (zh ? "迁移未完成" : "Migration did not finish")}</p>
            <button type="button" className="data-migration__retry" onClick={onRetry}>
              {zh ? "重试" : "Retry"}
            </button>
          </div>
        ) : null}
      </section>
    </main>
  );
}
