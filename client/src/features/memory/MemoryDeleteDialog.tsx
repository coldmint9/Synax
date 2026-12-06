import { useState } from "react";
import {
  AlertDialog,
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/shared/ui/ui/Dialog";
import { Button } from "@/shared/ui/ui/Button";
import { useLocale } from "../../shared/hooks/useLocale";
import { AppError } from "../../shared/lib/appError";





export function MemoryDeleteDialog({
  open,
  title,
  body,
  onClose,
  onConfirm,
}: {
  open: boolean;
  title: string;
  body: string;
  onClose: () => void;
  onConfirm: () => Promise<void>;
}) {
  const { t } = useLocale();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const confirm = async () => {
    setPending(true);
    setError(null);
    try {
      await onConfirm();
      onClose();
    } catch (cause) {
      setError(
        cause instanceof AppError && cause.statusCode === 403
          ? t("memoryPageReadOnly")
          : cause instanceof Error
            ? cause.message
            : String(cause),
      );
    } finally {
      setPending(false);
    }
  };

  return (
    <AlertDialog open={open} onClose={onClose}>
      <DialogContent size="sm">
          <DialogHeader>
            <DialogTitle>{title}</DialogTitle>
          </DialogHeader>
          <DialogBody>
            <p>{body}</p>
            {error && (
              <p className="memory-form__error" role="alert">
                {error}
              </p>
            )}
          </DialogBody>
          <DialogFooter>
            <Button variant="ghost" onClick={onClose}>
              {t("memoryPageCancel")}
            </Button>
            <Button
              variant="danger"
              pending={pending}
              onClick={() => void confirm()}
            >
              {t("memoryPageDelete")}
            </Button>
          </DialogFooter>
      </DialogContent>
    </AlertDialog>
  );
}
