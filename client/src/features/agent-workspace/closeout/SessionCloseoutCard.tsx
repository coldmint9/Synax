import {
  useCallback,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { useNavigate } from "react-router-dom";
import type { AgentRun, AgentSession } from "../../../adapters/transport/agentRuntime";
import type {
  CloseoutReport,
  CloseoutStep,
} from "../../../../../packages/contracts/closeout";
import { useLocale } from "../../../shared/hooks/useLocale";
import { Check, X } from "../../../shared/ui/icons";
import { LoadingIcon } from "../../../shared/ui/ui/LoadingIcon";
import { sessionPath } from "../sessionRoutes";
import { startCloseoutStep } from "./closeoutActions";
import {
  claimActiveCloseout,
  closeoutFactsText,
  closeoutKey,
  closeoutStatusLabel,
  isActiveCloseout,
  isCloseoutCollapsed,
  releaseActiveCloseout,
  setActiveCloseout,
  setCloseoutCollapsed,
  subscribeCloseoutUi,
} from "./closeoutModel";
import "./closeout.css";













export function SessionCloseoutCard({
  session,
  report,
  run,
  interactive,
}: {
  session: AgentSession;
  report: CloseoutReport;
  run: AgentRun | null;
  interactive: boolean;
}) {
  const navigate = useNavigate();
  const { locale } = useLocale();
  const zh = locale === "zh";
  const key = closeoutKey(session.id, report.runId);
  const collapsed = useSyncExternalStore(
    subscribeCloseoutUi,
    () => isCloseoutCollapsed(key),
    () => false,
  );
  const [starting, setStarting] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const primaryRef = useRef<HTMLButtonElement | null>(null);
  const decision = report.decision ?? null;
  
  
  const steps =
    report.steps.length <= 2
      ? report.steps
      : decision
        ? [
            ...report.steps.filter((step) => step.id === decision.stepId),
            ...report.steps.filter((step) => step.id !== decision.stepId),
          ].slice(0, 2)
        : report.steps.slice(0, 2);
  const primary =
    steps.find((step) => step.primary) ?? steps[0] ?? null;
  const meta = [closeoutStatusLabel(run, zh), closeoutFactsText(report.facts, zh)]
    .filter(Boolean)
    .join(" · ");
  const receipt = collapsed || !interactive;
  const opens = Boolean(decision?.targetSessionId);

  const start = async (step: CloseoutStep) => {
    if (starting) return;
    setStarting(step.id);
    setError(null);
    try {
      await startCloseoutStep({ session, report, step, navigate, zh });
      
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      setStarting(null);
    }
  };

  
  
  
  const bindShortcut = useCallback(
    (element: HTMLElement | null) => {
      if (!element || !interactive) return;
      claimActiveCloseout(key);
      const onKeyDown = (event: KeyboardEvent) => {
        if (!isActiveCloseout(key)) return;
        if (
          event.key === "Escape" &&
          element.contains(document.activeElement) &&
          !event.defaultPrevented
        ) {
          setCloseoutCollapsed(key, true);
          return;
        }
        if (!(event.metaKey || event.ctrlKey) || event.key !== "Enter") return;
        const active = document.activeElement as HTMLElement | null;
        if (
          active &&
          (active.tagName === "TEXTAREA" ||
            active.tagName === "INPUT" ||
            active.isContentEditable)
        )
          return;
        const button = primaryRef.current;
        if (!button || button.disabled) return;
        event.preventDefault();
        button.click();
      };
      document.addEventListener("keydown", onKeyDown);
      return () => {
        document.removeEventListener("keydown", onKeyDown);
        releaseActiveCloseout(key);
      };
    },
    [interactive, key],
  );

  if (receipt) {
    const openChosen = () => {
      if (!decision?.targetSessionId) return;
      navigate(sessionPath(session.projectId, decision.targetSessionId));
    };
    const body = (
      <>
        <span className="session-closeout-recap">{report.recap}</span>
        {report.ask ? <span className="session-closeout-ask">{report.ask}</span> : null}
        {meta ? <span className="session-closeout-meta">{meta}</span> : null}
        {decision ? (
          <span className="session-closeout-actions">
            <button
              type="button"
              className="session-closeout-btn is-chosen"
              aria-pressed="true"
              aria-label={
                opens
                  ? `${zh ? "打开新会话" : "Open session"}：${decision.title}`
                  : decision.title
              }
              title={opens ? (zh ? "打开新会话" : "Open session") : decision.title}
              disabled={!opens}
              onClick={opens ? openChosen : undefined}
            >
              <Check
                size={13}
                className="session-closeout-check"
                aria-hidden="true"
              />
              {decision.label}
            </button>
          </span>
        ) : null}
      </>
    );
    
    
    if (interactive && !decision) {
      return (
        <button
          type="button"
          className="session-closeout is-mini is-folded"
          aria-expanded="false"
          aria-label={zh ? "展开收尾" : "Expand closeout"}
          data-closeout-run-id={report.runId}
          onClick={() => setCloseoutCollapsed(key, false)}
        >
          {body}
        </button>
      );
    }
    return (
      <div
        className="session-closeout is-mini"
        data-closeout-run-id={report.runId}
      >
        {body}
      </div>
    );
  }

  return (
    <section
      ref={bindShortcut}
      className="session-closeout"
      aria-label={zh ? "会话收尾" : "Session closeout"}
      data-closeout-run-id={report.runId}
      onPointerEnter={() => setActiveCloseout(key)}
      onFocusCapture={() => setActiveCloseout(key)}
    >
      <button
        type="button"
        className="session-closeout-x"
        aria-label={zh ? "收起收尾" : "Collapse closeout"}
        onClick={() => setCloseoutCollapsed(key, true)}
      >
        <X size={15} aria-hidden="true" />
      </button>

      <div className="session-closeout-text">
        <p className="session-closeout-recap">{report.recap}</p>
      </div>

      {report.ask ? <p className="session-closeout-ask">{report.ask}</p> : null}

      <div className="session-closeout-actions">
        {steps.map((step) => {
          const chosen = decision?.stepId === step.id;
          const stepOpens = chosen && decision?.targetSessionId;
          const emphasized = decision ? chosen : step.primary === true;
          return (
            <button
              key={step.id}
              type="button"
              ref={step === primary && !decision ? primaryRef : undefined}
              className={[
                "session-closeout-btn",
                emphasized ? "primary" : "",
                decision && !chosen ? "is-dimmed" : "",
              ]
                .filter(Boolean)
                .join(" ")}
              aria-label={
                stepOpens
                  ? `${zh ? "打开新会话" : "Open session"}：${step.title}`
                  : step.title
              }
              aria-pressed={decision ? chosen : undefined}
              title={stepOpens ? (zh ? "打开新会话" : "Open session") : step.title}
              disabled={!stepOpens && (!interactive || starting !== null)}
              onClick={() => {
                if (stepOpens) {
                  navigate(
                    sessionPath(session.projectId, decision.targetSessionId as string),
                  );
                  return;
                }
                void start(step);
              }}
            >
              {starting === step.id ? <LoadingIcon size={12} /> : null}
              {chosen ? (
                <Check
                  size={13}
                  className="session-closeout-check"
                  aria-hidden="true"
                />
              ) : null}
              {step.label}
              {!decision && step.primary ? (
                <span className="session-closeout-key" aria-hidden="true">
                  ⌘↵
                </span>
              ) : null}
            </button>
          );
        })}
      </div>

      {error ? (
        <p className="session-closeout-error" role="alert">
          {zh ? `无法开始：${error}` : `Could not start: ${error}`}
        </p>
      ) : null}
    </section>
  );
}
