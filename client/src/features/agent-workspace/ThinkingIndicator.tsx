import { useLocale } from "../../shared/hooks/useLocale";
import { StatusIndicator } from "../../shared/ui/StatusIndicator";
import { ThinkingStateMark } from "../../shared/ui/thinking-state";
import "./thinkingIndicator.css";


const ROW_CLASS = "session-thinking-status";






function WorkingIndicator() {
  const { t } = useLocale();
  return (
    <StatusIndicator
      active
      label={t("sessionPendingWorking")}
      icon={<ThinkingStateMark state="wait" live size={18} />}
      className={ROW_CLASS}
      data-phase="working"
      data-testid="thinking-indicator"
    />
  );
}





function PendingResponseIndicator() {
  const { t } = useLocale();
  return (
    <StatusIndicator
      active
      label={t("sessionPendingThinking")}
      icon={<ThinkingStateMark state="think" live size={18} />}
      className={ROW_CLASS}
      data-phase="thinking"
      data-testid="thinking-indicator"
    />
  );
}

export function ThinkingIndicator({
  label,
  quiet = false,
}: {
  label?: string;
  
  quiet?: boolean;
}) {
  
  if (label != null)
    return (
      <StatusIndicator
        active
        label={label}
        icon={<ThinkingStateMark state="wait" live size={18} />}
        className={ROW_CLASS}
        data-testid="thinking-indicator"
      />
    );
  return quiet ? <WorkingIndicator /> : <PendingResponseIndicator />;
}
