import { Button } from "@/shared/ui/ui/Button";
import { formatContextLimit } from "../../../shared/lib/formatTokens";
import { ChevronDown, ChevronRight, Pencil, ShieldCheck, Trash2 } from "@/shared/ui/icons";
import {
  PROVIDER_LOGO_ASSETS,
  REASONING_EFFORT_LABELS,
  apiFormatLabel,
  modelsWithContextLimit,
  type ApiProviderDraft,
} from "../lib/providerPresets";
import { ProviderLogo } from "../../../shared/ui/ProviderLogo";
import { IconSurface } from "../../../shared/ui/IconSurface";
import { useLocale } from "../../../shared/hooks/useLocale";
import { LoadingIcon } from "@/shared/ui/ui/LoadingIcon";
import type { ProviderProbe } from "../lib/providerProbe";

interface LlmProviderCardProps {
  draft: ApiProviderDraft;
  isDefault: boolean;
  isSaved: boolean;
  saving: boolean;
  /** The latest connectivity probe, only while it still describes this connection. */
  probe?: ProviderProbe;
  expanded: boolean;
  onToggleExpand: () => void;
  onEdit: () => void;
  onSetDefault: () => void;
  onRemove: () => void;
}

export function LlmProviderCard({
  draft,
  isDefault,
  isSaved,
  saving,
  probe,
  expanded,
  onToggleExpand,
  onEdit,
  onSetDefault,
  onRemove,
}: LlmProviderCardProps) {
  const { t } = useLocale();
  const logo = PROVIDER_LOGO_ASSETS[draft.id];
  const connectivity = probeDetail(t, probe);
  
  const windowModels = modelsWithContextLimit(draft);
  const largestWindow = windowModels.reduce(
    (max, model) => Math.max(max, model.contextLimit),
    0,
  );

  return (
    <div className="settings-item overflow-hidden">
      <button
        type="button"
        className="flex w-full items-center gap-3 p-3 text-left transition-colors"
        onClick={onToggleExpand}
      >
        {logo ? (
          <ProviderLogo
            src={logo.src}
            alt={draft.label}
            invertOnDark={logo.invertOnDark}
          />
        ) : (
          <IconSurface tone="muted" size="xs">
            <span className="text-[10px] font-bold">
              {draft.label[0]?.toUpperCase()}
            </span>
          </IconSurface>
        )}
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2">
            <span className="text-xs font-medium text-foreground truncate">
              {draft.label}
            </span>
            {isDefault && (
              <span className="settings-chip">{t("llmCardDefault")}</span>
            )}
          </div>
          <div className="flex items-center gap-1.5 text-[11px] text-muted-foreground truncate">
            <span className="truncate font-mono">{draft.model}</span>
            {windowModels.length > 0 && (
              <span className="shrink-0 rounded-full bg-primary/10 px-1.5 py-px text-[9px] font-medium text-primary">
                {`上下文 ${formatContextLimit(largestWindow)}${windowModels.length > 1 ? ` ×${windowModels.length}` : ""}`}
              </span>
            )}
          </div>
        </div>
        <StatusDot saving={saving} probe={probe} />
        {expanded ? (
          <ChevronDown size={14} className="text-muted-foreground" />
        ) : (
          <ChevronRight size={14} className="text-muted-foreground" />
        )}
      </button>

      {expanded && (
        <div className="space-y-2 border-t soft-rule p-3">
          <div className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-[11px]">
            <span className="text-muted-foreground">API Key</span>
            <span className="text-foreground font-mono truncate">
              {draft.apiKeyMasked || (draft.apiKey ? "••••••••" : "—")}
            </span>
                <span className="text-muted-foreground">Base URL</span>
                <span className="text-foreground font-mono truncate">
                  {draft.baseUrl || "—"}
                </span>
            <span className="text-muted-foreground">协议</span>
            <span className="text-foreground">
              {apiFormatLabel(draft.format)}
            </span>
            <span className="text-muted-foreground">{t("llmCardModel")}</span>
            <span className="text-foreground font-mono truncate">
              {draft.model || "—"}
            </span>
            <span className="text-muted-foreground">上下文窗口</span>
            <span className="text-foreground font-mono truncate">
              {windowModels.length > 0
                ? windowModels
                    .map(
                      (model) =>
                        `${model.id} ${formatContextLimit(model.contextLimit)}`,
                    )
                    .join("、")
                : "—"}
            </span>
            <span className="text-muted-foreground">思考强度</span>
            <span className="text-foreground">
              {(draft.reasoningEfforts?.length ?? 0) > 0
                ? draft
                    .reasoningEfforts!.map((e) => REASONING_EFFORT_LABELS[e])
                    .join(" / ")
                : "不限制"}
            </span>
            <span className="text-muted-foreground">{t("llmCardConnectivity")}</span>
            <span className={`min-w-0 break-words ${probe?.status === "failed" ? "text-destructive" : "text-foreground"}`}>
              {connectivity}
            </span>
          </div>
          <div className="flex items-center gap-2 pt-1">
            <Button size="sm" variant="secondary" onClick={onEdit}>
              <Pencil size={12} />
              编辑
            </Button>
            {isSaved && !isDefault && (
              <Button size="sm" variant="secondary" onClick={onSetDefault}>
                <ShieldCheck size={12} />
                {t("llmCardSetDefault")}
              </Button>
            )}
            <Button size="sm" variant="danger-soft" onClick={onRemove}>
              <Trash2 size={12} />
              {t("llmCardDelete")}
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}

/** What the dot stands for, shown on hover and in the expanded details. */
function probeDetail(t: ReturnType<typeof useLocale>["t"], probe: ProviderProbe | undefined): string {
  if (!probe) return t("llmProviderProbeUnknown");
  if (probe.status === "checking") return t("llmProviderProbeChecking");
  if (probe.status === "failed") return probe.error;
  return `${t("llmProviderProbeOk")} · ${probe.latencyMs} ms`;
}

function StatusDot({
  saving,
  probe,
}: {
  saving: boolean;
  probe?: ProviderProbe;
}) {
  const { t } = useLocale();
  const status = saving ? "checking" : (probe?.status ?? "unknown");
  if (status === "checking")
    return (
      <LoadingIcon
        size={12}
        label={probe?.status === "checking" ? t("llmProviderProbeChecking") : undefined}
        className="text-muted-foreground"
      />
    );
  const tone =
    status === "ok"
      ? "bg-success"
      : status === "failed"
        ? "bg-destructive"
        : "bg-muted-foreground/30";
  const detail = probeDetail(t, probe);
  return (
    <span
      role="img"
      aria-label={detail}
      title={detail}
      className={`h-2 w-2 shrink-0 rounded-full ${tone}`}
    />
  );
}
