import { findQuickAction, type Locale, type QuickActionAttachment } from "./quickActions";
import { QuickActionChip } from "./QuickActionChip";
import "./quickActionAttachment.css";

interface Props {
  attachment: QuickActionAttachment;
  locale: Locale;
  
  ready?: boolean;
  onDismiss: () => void;
}






export function QuickActionAttachmentBar({ attachment, locale, ready = !attachment.requiresInput, onDismiss }: Props) {
  const zh = locale === "zh";
  const waitingInput = attachment.requiresInput && !ready;
  return (
    <div className="quick-action-attachment-row">
      <QuickActionChip
        action={findQuickAction(attachment.actionId)}
        title={attachment.title}
        locale={locale}
        hint={waitingInput ? attachment.hint : undefined}
        waitingInput={waitingInput}
        onRemove={onDismiss}
        removeLabel={zh
          ? `移除快捷操作：${attachment.title}`
          : `Remove quick action: ${attachment.title}`}
      />
    </div>
  );
}
