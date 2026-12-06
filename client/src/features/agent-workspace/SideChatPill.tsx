import { MessageCircle } from "@/shared/ui/icons";
import { useLocale } from "../../shared/hooks/useLocale";






export function SideChatPill({ onOpen }: { onOpen: () => void }) {
  const { t } = useLocale();
  return (
    <button
      type="button"
      className="side-chat-pill"
      data-side-chat-pill="true"
      aria-label={t("sideChatOpen")}
      title={t("sideChatOpen")}
      onClick={onOpen}
    >
      <MessageCircle size={15} aria-hidden="true" />
      <span className="side-chat-pill-label">{t("sideChatTitle")}</span>
    </button>
  );
}
