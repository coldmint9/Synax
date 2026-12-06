import { Sparkles, X } from "@/shared/ui/icons";
import type { Locale, QuickAction } from "./quickActions";
import "./quickActionAttachment.css";

interface Props {
  
  action?: QuickAction;
  title: string;
  locale: Locale;
  
  hint?: string;
  
  waitingInput?: boolean;
  onRemove?: () => void;
  removeLabel?: string;
}






export function QuickActionChip({
  action, title, locale, hint, waitingInput = false, onRemove, removeLabel,
}: Props) {
  const Icon = action?.icon ?? Sparkles;
  const tooltip = hint || action?.description[locale] || title;
  return (
    <span
      className="quick-action-attachment"
      data-input={waitingInput ? "true" : undefined}
      title={tooltip}
    >
      <span className="quick-action-attachment__icon"><Icon size={13} aria-hidden="true" /></span>
      <span className="quick-action-attachment__copy"><strong>{title}</strong></span>
      {onRemove && (
        <button
          type="button"
          className="quick-action-attachment__remove"
          aria-label={removeLabel ?? title}
          onClick={onRemove}
        >
          <X size={12} aria-hidden="true" />
        </button>
      )}
    </span>
  );
}
