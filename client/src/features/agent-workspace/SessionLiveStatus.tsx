import { WifiOff } from "@/shared/ui/icons";
import { useLocale } from "../../shared/hooks/useLocale";
import { useRuntimeConnectionStore } from "../../shared/state/runtimeConnectionStore";







export function SessionLiveStatus({ sessionId }: { sessionId?: string }) {
  const stalled = useRuntimeConnectionStore(
    state => Boolean(sessionId && state.stalled[sessionId]),
  );
  const { t } = useLocale();
  if (!stalled) return null;
  return (
    <div
      role="status"
      title={t("sessionLiveStalledHint")}
      className="flex items-center gap-2 rounded-md border border-border/50 bg-muted/40 px-3 py-1.5 text-[11px] leading-4 text-muted-foreground"
    >
      <WifiOff size={13} aria-hidden="true" />
      <span>{t("sessionLiveStalled")}</span>
    </div>
  );
}
