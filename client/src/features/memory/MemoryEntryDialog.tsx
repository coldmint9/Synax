import { useState } from "react";
import {
  Dialog,
  DialogBody,
  DialogCloseButton,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/shared/ui/ui/Dialog";
import { Field, Input, Label, TextArea } from "@/shared/ui/ui/Field";
import { Button } from "@/shared/ui/ui/Button";
import { useLocale } from "../../shared/hooks/useLocale";
import { AppError } from "../../shared/lib/appError";
import type { MemoryPatch, MemoryRecord } from "../../adapters/transport/memory";

const MAX_TAGS = 8;
const MAX_TAG_LENGTH = 32;
const MAX_TITLE_LENGTH = 120;
const MAX_CONTENT_LENGTH = 2000;





export function MemoryEntryDialog({
  entry,
  onClose,
  onSave,
}: {
  entry: MemoryRecord;
  onClose: () => void;
  onSave: (patch: MemoryPatch) => Promise<void>;
}) {
  const { t } = useLocale();
  const [title, setTitle] = useState(entry.title);
  const [content, setContent] = useState(entry.content);
  const [tags, setTags] = useState(entry.tags.join(", "));
  const [confidence, setConfidence] = useState(String(entry.confidence));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const parsedTags = tags
    .split(",")
    .map((tag) => tag.trim())
    .filter(Boolean);
  const parsedConfidence = Number(confidence);
  const valid =
    title.trim().length > 0 &&
    content.trim().length > 0 &&
    parsedTags.length <= MAX_TAGS &&
    parsedTags.every((tag) => tag.length <= MAX_TAG_LENGTH) &&
    Number.isFinite(parsedConfidence) &&
    parsedConfidence >= 0 &&
    parsedConfidence <= 1;

  const submit = async () => {
    if (!valid || saving) return;
    setSaving(true);
    setError(null);
    try {
      await onSave({
        title: title.trim(),
        content: content.trim(),
        tags: parsedTags,
        confidence: parsedConfidence,
      });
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
      setSaving(false);
    }
  };

  return (
    <Dialog open onClose={onClose}>
      <DialogContent size="md">
          <DialogHeader>
            <DialogTitle>{t("memoryPageEntryTitle")}</DialogTitle>
            <DialogCloseButton aria-label={t("memoryPageClose")} />
          </DialogHeader>
          <DialogBody>
            <form
              className="memory-form"
              onSubmit={(event) => {
                event.preventDefault();
                void submit();
              }}
            >
              <Field>
                <Label>{t("memoryPageFieldTitle")}</Label>
                <Input
                  value={title}
                  maxLength={MAX_TITLE_LENGTH}
                  autoFocus
                  required
                  onChange={(event) => setTitle(event.target.value)}
                />
              </Field>
              <Field>
                <Label>{t("memoryPageFieldContent")}</Label>
                <TextArea
                  value={content}
                  rows={5}
                  maxLength={MAX_CONTENT_LENGTH}
                  required
                  onChange={(event) => setContent(event.target.value)}
                />
              </Field>
              <Field>
                <Label>{t("memoryPageFieldTags")}</Label>
                <Input
                  value={tags}
                  onChange={(event) => setTags(event.target.value)}
                />
              </Field>
              <Field>
                <Label>{t("memoryPageFieldConfidence")}</Label>
                <Input
                  type="number"
                  min={0}
                  max={1}
                  step={0.05}
                  value={confidence}
                  invalid={!Number.isFinite(parsedConfidence)}
                  onChange={(event) => setConfidence(event.target.value)}
                />
              </Field>
              {error && (
                <p className="memory-form__error" role="alert">
                  {error}
                </p>
              )}
            </form>
          </DialogBody>
          <DialogFooter>
            <Button variant="ghost" onClick={onClose}>
              {t("memoryPageCancel")}
            </Button>
            <Button
              variant="primary"
              pending={saving}
              disabled={!valid}
              onClick={() => void submit()}
            >
              {saving ? t("memoryPageSaving") : t("memoryPageSave")}
            </Button>
          </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
