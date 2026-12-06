import { RotateCw, WifiOff } from "@/shared/ui/icons";
import { useLocale } from "../../shared/hooks/useLocale";
import type { AutoResumeItem } from "../../adapters/transport/agentRuntime";
import { PixelLoader } from "./LoadingState";









export function SessionAutoResumeIndicator({ item }: { item: AutoResumeItem }) {
  const { t } = useLocale();
  if (item.phase === "waiting_network")
    return (
      <span
        className="session-list-auto-resume"
        data-phase={item.phase}
        title={t("sessionAutoResumeWaitingNetwork")}
      >
        <WifiOff size={12} aria-hidden="true" />
        <span className="sr-only">{t("sessionAutoResumeWaitingNetwork")}</span>
      </span>
    );
  if (item.phase === "retrying")
    return (
      <span
        className="session-list-auto-resume"
        data-phase={item.phase}
        title={t("sessionAutoResumeRetrying", { count: Math.max(1, item.attempts) })}
      >
        <RotateCw size={12} aria-hidden="true" />
        <span className="sr-only">
          {t("sessionAutoResumeRetrying", { count: Math.max(1, item.attempts) })}
        </span>
      </span>
    );
  return (
    <span
      className="session-list-auto-resume"
      data-phase={item.phase}
      title={t("sessionAutoResumeQueued")}
    >
      <PixelLoader />
      <span className="sr-only">{t("sessionAutoResumeQueued")}</span>
    </span>
  );
}
