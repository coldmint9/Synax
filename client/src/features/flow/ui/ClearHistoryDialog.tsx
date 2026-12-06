



import { Eraser } from "lucide-react";
import { useState } from "react";
import { useLocale } from "../../../shared/hooks/useLocale";
import { Button } from "@/shared/ui/ui/Button";
import {
  Dialog,
  DialogBody,
  DialogCloseButton,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/shared/ui/ui/Dialog";
import { clearFlowHistory } from "../data/flow-history";

export function ClearHistoryDialog({
  channelId,
  name,
  onClose,
}: {
  channelId: string;
  name: string;
  onClose: () => void;
}) {
  const { t } = useLocale();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const confirm = async () => {
    if (pending) return;
    setPending(true);
    setError(null);
    try {
      await clearFlowHistory(channelId);
      onClose();
    } catch (cause) {
      setPending(false);
      
      const reason = cause instanceof Error ? cause.message.trim() : "";
      setError(reason || t("flowClearHistoryFailed"));
    }
  };

  return (
    <Dialog open onClose={onClose}>
      <DialogContent size="sm">
          <DialogHeader>
            <DialogTitle>{t("flowClearHistoryTitle", { name })}</DialogTitle>
            <DialogCloseButton />
          </DialogHeader>
          <DialogBody>
            <p className="flow-d-note">{t("flowClearHistoryConsequence", { name })}</p>
            {error ? (
              <p className="flow-d-note bad" role="alert">
                {error}
              </p>
            ) : null}
          </DialogBody>
          <DialogFooter>
            <Button variant="ghost" onClick={onClose}>
              {t("flowCancel")}
            </Button>
            <Button variant="danger" pending={pending} onClick={() => void confirm()}>
              <Eraser size={13} aria-hidden="true" />
              {t("flowClearHistoryConfirm")}
            </Button>
          </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
