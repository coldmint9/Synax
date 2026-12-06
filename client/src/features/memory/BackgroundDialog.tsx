import { use, useState, type ReactNode } from "react";
import type { BackgroundChange, BackgroundContent, BackgroundEntry, BackgroundProposal, BackgroundSource } from "../../../../packages/memory/src/background-contracts";
import { Button } from "@/shared/ui/ui/Button";
import { Dialog, DialogBody, DialogCloseButton, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/shared/ui/ui/Dialog";
import { Field, Input, Label, TextArea } from "@/shared/ui/ui/Field";
import { memoryApi, type MemoryEnvelope } from "../../adapters/transport/memory";
import { flowApi } from "../../adapters/transport/flow";
import { useLocale } from "../../shared/hooks/useLocale";
import { AppError } from "../../shared/lib/appError";

type Write = () => Promise<MemoryEnvelope<unknown>>;
type Failure = { kind: "conflict" | "limit" | "error" } | { kind: "invalid"; message: string };

interface DialogActions {
  onClose: () => void;
  onSaved: () => void;
}

type SourcePreview =
  | { kind: "idle" }
  | { kind: "loading" }
  | { kind: "ready"; text: string }
  | { kind: "unavailable" };

function BackgroundSourceDetails({ source }: { source: BackgroundSource }) {
  const { t } = useLocale();
  const [preview, setPreview] = useState<SourcePreview>({ kind: "idle" });

  const readSource = async () => {
    if (source.kind !== "member") return;
    setPreview({ kind: "loading" });
    try {
      const page = await flowApi.history(source.channelId, source.seq + 1, 1);
      const match = page.events.find((event) => event.type === "message.posted"
        && event.channelId === source.channelId && event.seq === source.seq
        && event.payload.messageId === source.messageId);
      if (match?.type === "message.posted") {
        setPreview({ kind: "ready", text: match.payload.text });
        return;
      }
    } catch {
      
    }
    setPreview({ kind: "unavailable" });
  };

  return (
    <div className="memory-background__source">
      <dt>{t("memoryPageCause")}</dt>
      <dd>
        {source.kind === "user" ? t("memoryBackgroundSourceUser") : (
          <>
            <div className="memory-evidence">
              <code>{source.channelId}</code>
              <code>#{source.seq}</code>
              <code>{source.messageId}</code>
              <code>{source.agentId}</code>
            </div>
            <Button size="xs" variant="outline" pending={preview.kind === "loading"}
              aria-expanded={preview.kind === "ready"} onClick={() => {
                if (preview.kind === "ready") setPreview({ kind: "idle" });
                else void readSource();
              }}>
              {t(preview.kind === "ready" ? "memoryBackgroundHideSource" : "memoryBackgroundReadSource")}
            </Button>
            {preview.kind === "ready" && <blockquote className="memory-entry__content">{preview.text}</blockquote>}
            {preview.kind === "unavailable" && <p role="status">{t("memoryBackgroundSourceUnavailable")}</p>}
          </>
        )}
      </dd>
    </div>
  );
}

function useBackgroundWrite({ onClose, onSaved }: DialogActions) {
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<Failure | null>(null);

  const run = async (write: Write) => {
    if (busy) return;
    setBusy(true);
    setFailure(null);
    try {
      await write();
    } catch (error) {
      if (error instanceof AppError && error.statusCode === 409) {
        setFailure({ kind: "conflict" });
      } else if (error instanceof AppError && error.code === "limit") {
        setFailure({ kind: "limit" });
      } else if (error instanceof AppError && error.statusCode === 400) {
        setFailure({ kind: "invalid", message: error.message });
      } else {
        setFailure({ kind: "error" });
      }
      setBusy(false);
      return;
    }
    
    onClose();
    onSaved();
  };
  return { busy, failure, run };
}

export function BackgroundDialogFrame({ title, project, onClose, children, footer }: {
  title: string;
  project: string;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
}) {
  const { t } = useLocale();
  return (
    <Dialog open onClose={onClose}>
      <DialogContent size="md">
          <DialogHeader>
            <DialogTitle>{title}</DialogTitle>
            <DialogCloseButton aria-label={t("memoryPageClose")} />
          </DialogHeader>
          <DialogBody>
            <p className="memory-scope">{t("memoryBackgroundProject", { project })}</p>
            {children}
          </DialogBody>
          {footer && <DialogFooter>{footer}</DialogFooter>}
      </DialogContent>
    </Dialog>
  );
}

function FailureNotice({ failure }: { failure: Failure | null }) {
  const { t } = useLocale();
  if (!failure) return null;
  const message = failure.kind === "invalid" ? failure.message
    : t(failure.kind === "conflict" ? "memoryBackgroundConflict"
      : failure.kind === "limit" ? "memoryBackgroundLimit" : "memoryBackgroundWriteFailed");
  return <p role="alert" className="memory-form__error">{message}</p>;
}

interface BackgroundDialogProps extends DialogActions {
  projectId: string;
  project: string;
}

export function BackgroundEntryDetail({ resource, ...props }: BackgroundDialogProps & {
  resource: Promise<BackgroundEntry | null>;
}) {
  const { t } = useLocale();
  const entry = use(resource);
  return entry ? <BackgroundEntryEditor {...props} entry={entry} /> : (
    <BackgroundDialogFrame project={props.project} title={t("memoryBackgroundRead")} onClose={props.onClose}>
      <p role="alert">{t("memoryBackgroundEntryUnavailable")}</p>
    </BackgroundDialogFrame>
  );
}

const blankContent: BackgroundContent = { title: "", gist: "", body: "" };

export function BackgroundEntryEditor({ entry, projectId, project, onClose, onSaved }: BackgroundDialogProps & {
  entry?: BackgroundEntry;
}) {
  const { t } = useLocale();
  const [draft, setDraft] = useState<BackgroundContent>(entry ?? blankContent);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const { busy, failure, run } = useBackgroundWrite({ onClose, onSaved });
  const content = {
    title: draft.title.trim(),
    gist: draft.gist.trim(),
    body: draft.body.trim(),
    ...(draft.reviewAfter ? { reviewAfter: draft.reviewAfter } : {}),
  };
  const titleTooLong = [...content.title].length > 40;
  const gistTooLong = [...content.gist].length > 80;
  const bodyTooLong = [...content.body].length > 1500;
  const valid = content.title && content.gist && content.body && !titleTooLong && !gistTooLong && !bodyTooLong;

  const apply = (change: BackgroundChange) =>
    run(() => memoryApi.background.apply({ projectId, change }));

  const save = () => {
    if (!valid || failure?.kind === "conflict") return;
    void apply(entry
      ? { kind: "update", entryId: entry.id, expectedRevision: entry.revision, content }
      : { kind: "create", content });
  };

  const reload = () => {
    onClose();
    onSaved();
  };

  return (
    <BackgroundDialogFrame
      project={project}
      title={t(confirmRemove ? "memoryBackgroundWithdraw" : entry ? "memoryPageEdit" : "memoryBackgroundPublish")}
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>{t("memoryPageClose")}</Button>
          {failure?.kind === "conflict" ? (
            <Button onClick={reload}>{t("memoryBackgroundReload")}</Button>
          ) : confirmRemove && entry ? (
            <Button variant="danger" pending={busy} onClick={() => void apply({
              kind: "remove", entryId: entry.id, expectedRevision: entry.revision,
            })}>{t("memoryBackgroundWithdraw")}</Button>
          ) : (
            <>
              {entry && <Button variant="danger-soft" disabled={busy} onClick={() => setConfirmRemove(true)}>{t("memoryBackgroundWithdraw")}</Button>}
              <Button variant="primary" pending={busy} disabled={!valid} onClick={save}>
                {t(entry ? "memoryPageSave" : "memoryBackgroundPublish")}
              </Button>
            </>
          )}
        </>
      }
    >
      {confirmRemove && entry ? (
        <p>{t("memoryBackgroundWithdrawConfirm", { title: entry.title })}</p>
      ) : (
        <form className="memory-form" onSubmit={(event) => { event.preventDefault(); save(); }}>
          <Field>
            <Label>{t("memoryPageFieldTitle")}</Label>
            <Input autoFocus required maxLength={80} invalid={titleTooLong} value={draft.title}
              onChange={(event) => setDraft({ ...draft, title: event.target.value })} />
            {titleTooLong && <p className="memory-form__error">{t("memoryBackgroundCharacterLimit", { limit: 40 })}</p>}
          </Field>
          <Field>
            <Label>{t("memoryBackgroundGist")}</Label>
            <Input required maxLength={160} invalid={gistTooLong} value={draft.gist}
              onChange={(event) => setDraft({ ...draft, gist: event.target.value })} />
            {gistTooLong && <p className="memory-form__error">{t("memoryBackgroundCharacterLimit", { limit: 80 })}</p>}
          </Field>
          <Field>
            <Label>{t("memoryPageFieldContent")}</Label>
            <TextArea required rows={7} maxLength={3000} invalid={bodyTooLong} value={draft.body}
              onChange={(event) => setDraft({ ...draft, body: event.target.value })} />
            {bodyTooLong && <p className="memory-form__error">{t("memoryBackgroundCharacterLimit", { limit: 1500 })}</p>}
          </Field>
          <Field>
            <Label>{t("memoryBackgroundReviewDate")}</Label>
            <Input type="date" value={draft.reviewAfter ?? ""}
              onChange={(event) => setDraft({ ...draft, reviewAfter: event.target.value })} />
          </Field>
        </form>
      )}
      {entry && (
        <dl className="memory-facts memory-background__facts">
          <div><dt>{t("memoryBackgroundEntryId")}</dt><dd><code>{entry.id}</code></dd></div>
          <div><dt>{t("memoryBackgroundVersion")}</dt><dd>{entry.revision}</dd></div>
          <div><dt>{t("memoryBackgroundPublishedBy")}</dt><dd>{entry.publishedBy}</dd></div>
          <BackgroundSourceDetails source={entry.source} />
        </dl>
      )}
      <FailureNotice failure={failure} />
    </BackgroundDialogFrame>
  );
}

export function BackgroundProposalDialog({ proposal, targetTitle, project, onClose, onSaved }: DialogActions & {
  proposal: BackgroundProposal;
  targetTitle?: string;
  project: string;
}) {
  const { t } = useLocale();
  const { busy, failure, run } = useBackgroundWrite({ onClose, onSaved });
  const change = proposal.change;
  const kindLabel = t(change.kind === "create" ? "memoryBackgroundProposedPublish"
    : change.kind === "update" ? "memoryBackgroundProposedEdit" : "memoryBackgroundProposedWithdraw");
  const review = (decision: "approve" | "reject") =>
    run(() => memoryApi.background.review({ projectId: proposal.projectId, proposalId: proposal.id, decision }));

  return (
    <BackgroundDialogFrame project={project} title={kindLabel} onClose={onClose} footer={
      <>
        <Button variant="ghost" onClick={onClose}>{t("memoryPageClose")}</Button>
        {failure?.kind === "conflict" && <Button onClick={() => { onClose(); onSaved(); }}>
          {t("memoryBackgroundReload")}
        </Button>}
        <Button variant="danger-soft" disabled={busy} onClick={() => void review("reject")}>
          {t("memoryBackgroundReject")}
        </Button>
        <Button variant={change.kind === "remove" ? "danger" : "primary"}
          pending={busy} disabled={failure?.kind === "conflict"} onClick={() => void review("approve")}>
          {t("memoryBackgroundApprove")}
        </Button>
      </>
    }>
      <dl className="memory-facts memory-background__facts">
        {change.kind !== "create" && (
          <>
            <div><dt>{t("memoryBackgroundEntryId")}</dt><dd>{targetTitle && <>{targetTitle} · </>}<code>{change.entryId}</code></dd></div>
            <div><dt>{t("memoryBackgroundVersion")}</dt><dd>{change.expectedRevision}</dd></div>
          </>
        )}
        <BackgroundSourceDetails source={proposal.source} />
      </dl>
      {change.kind === "remove" ? (
        <p>{t("memoryBackgroundWithdrawConfirm", { title: targetTitle ?? change.entryId })}</p>
      ) : (
        <dl className="memory-background__content">
          <div><dt>{t("memoryPageFieldTitle")}</dt><dd>{change.content.title}</dd></div>
          <div><dt>{t("memoryBackgroundGist")}</dt><dd className="memory-entry__content">{change.content.gist}</dd></div>
          <div><dt>{t("memoryPageFieldContent")}</dt><dd className="memory-entry__content">{change.content.body}</dd></div>
          {change.content.reviewAfter && (
            <div><dt>{t("memoryBackgroundReviewDate")}</dt><dd>{change.content.reviewAfter}</dd></div>
          )}
        </dl>
      )}
      <FailureNotice failure={failure} />
    </BackgroundDialogFrame>
  );
}
