import { useCallback, useId, useState, type FormEvent } from "react";
import { Button } from "../../../shared/ui/ui/Button";
import { useLocale } from "../../../shared/hooks/useLocale";
import { terminalUseActions } from "../terminal-use-actions";
import { terminalTailLines } from "../terminal-plain-text";
import {
  terminalLeaseLabel,
  terminalStateLabel,
  terminalTransportLabel,
  type TerminalUseModel,
} from "../terminal-use-model";
import "./terminalUse.css";


const VISIBLE_TAIL_LINES = 3;







export function TerminalUseCard({
  model,
  lines,
  error,
}: {
  model: TerminalUseModel;
  lines: readonly string[];
  error?: string | null;
}) {
  const { locale } = useLocale();
  const zh = locale === "zh";
  const [busy, setBusy] = useState<"take" | "release" | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [secret, setSecret] = useState("");
  const [sending, setSending] = useState(false);
  const secretFieldId = useId();
  const pending = model.pendingKind === "credential" ? model.pendingSecret : undefined;
  const ended = model.state === "exited" || model.state === "unconfirmed";
  const tail = terminalTailLines(lines, VISIBLE_TAIL_LINES);

  const move = useCallback(
    async (action: "take" | "release") => {
      if (busy) return;
      setBusy(action);
      setFailure(null);
      try {
        await (action === "take"
          ? terminalUseActions.takeover(model.projectId, model.sessionId)
          : terminalUseActions.handback(model.projectId, model.sessionId));
      } catch (reason) {
        setFailure(reason instanceof Error && reason.message ? reason.message : String(reason));
      } finally {
        setBusy(null);
      }
    },
    [busy, model.projectId, model.sessionId],
  );

  
  const sendSecret = useCallback(
    async (event: FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      if (!pending || sending || !secret) return;
      setSending(true);
      setFailure(null);
      try {
        await terminalUseActions.replySecret(model.projectId, model.sessionId, pending, secret);
        setSecret("");
      } catch (reason) {
        setFailure(reason instanceof Error && reason.message ? reason.message : String(reason));
      } finally {
        setSending(false);
      }
    },
    [model.projectId, model.sessionId, pending, secret, sending],
  );

  return (
    <article
      className="tu-card"
      data-terminal-session={model.sessionId}
      data-state={model.state}
      data-lease={model.leaseOwner}
      data-transport={model.transport}
    >
      <header className="tu-hd">
        <span className="tu-title" title={model.subtitle}>
          {model.title}
        </span>
        <span className="tu-pill" data-lease={model.leaseOwner} aria-live="polite">
          {terminalLeaseLabel(model.leaseOwner, zh)}
        </span>
      </header>
      <p className="tu-meta">
        <span>{terminalTransportLabel(model.transport, zh)}</span>
        <span>·</span>
        <span>{terminalStateLabel(model.state, zh)}</span>
        {model.pendingKind === "credential" && <span className="tu-need">{zh ? "等待凭据" : "Waiting for a credential"}</span>}
        {model.pendingKind === "prompt" && <span className="tu-need">{zh ? "等待远端输入" : "Waiting for input"}</span>}
      </p>
      {model.lastCommand && (
        <p className="tu-cmd" title={model.lastCommand.command}>
          <code>{model.lastCommand.command}</code>
          <span data-k={model.lastCommand.exitCode === 0 ? "ok" : "failed"}>
            {model.lastCommand.exitCode === null
              ? zh
                ? "退出码未知"
                : "Exit code unknown"
              : `exit ${model.lastCommand.exitCode}`}
          </span>
        </p>
      )}
      {tail.length > 0 && (
        <pre className="tu-tail" aria-live="off">
          {tail.join("\n")}
        </pre>
      )}
      {pending && !ended && (
        <form className="tu-secret" onSubmit={sendSecret}>
          <label
            className="tu-secret-label"
            htmlFor={secretFieldId}
            title={
              zh
                ? "只在本机加密交给宿主，不进对话记录，也不落盘"
                : "Sealed to the local host; never written to the conversation or to disk"
            }
          >
            {pending.label || (zh ? "凭据" : "Credential")}
          </label>
          <input
            id={secretFieldId}
            className="tu-secret-input"
            type="password"
            autoComplete="off"
            spellCheck={false}
            value={secret}
            disabled={sending}
            onChange={(event) => setSecret(event.target.value)}
          />
          <button className="tu-secret-submit" type="submit" disabled={sending || !secret}>
            {sending ? (zh ? "提交中…" : "Sending…") : zh ? "提交" : "Send"}
          </button>
        </form>
      )}
      {(failure || error) && (
        <p className="tu-error" role="alert">
          {failure || error}
        </p>
      )}
      <footer className="tu-ft">
        <Button
          variant="tertiary"
          size="sm"
          onClick={() => terminalUseActions.openDrawer(model.projectId, model.terminalId)}
        >
          {zh ? "打开终端" : "Open terminal"}
        </Button>
        {!ended &&
          (model.leaseOwner === "human" ? (
            <Button
              variant="primary"
              size="sm"
              disabled={busy !== null}
              onClick={() => void move("release")}
            >
              {busy === "release"
                ? zh
                  ? "交还中…"
                  : "Handing back…"
                : zh
                  ? "交还给 Agent"
                  : "Hand back to Agent"}
            </Button>
          ) : (
            <Button
              variant="primary"
              size="sm"
              disabled={busy !== null}
              onClick={() => void move("take")}
            >
              {busy === "take"
                ? zh
                  ? "接管中…"
                  : "Taking over…"
                : zh
                  ? "接管"
                  : "Take over"}
            </Button>
          ))}
      </footer>
    </article>
  );
}
