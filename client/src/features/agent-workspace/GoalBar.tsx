import { useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import {
  ChevronDown,
  ChevronUp,
  CircleAlert,
  CircleCheck,
  CircleDot,
  Pause,
  Play,
  Square,
} from "lucide-react";
import type {
  AgentGoalState,
  AgentGoalStatus,
  AgentSession,
} from "../../adapters/transport/agentRuntime";
import type { I18nKey } from "../../shared/lib/i18n";
import { useLocale } from "../../shared/hooks/useLocale";
import { useAgentSessionStore } from "./state/agentSessionStore";
import {
  GOAL_DEFAULT_MAX_ROUNDS,
  GOAL_MAX_ROUNDS_LIMIT,
  GOAL_STATUS_ANNOUNCEMENT,
  GOAL_STATUS_DOT,
  GOAL_STATUS_ICON,
  GOAL_STATUS_PHRASE,
  GOAL_TEXT_LIMIT,
  goalCanPause,
  goalCanResume,
  goalDurationCopy,
  goalEditErrors,
  goalLimitBelowUsed,
  goalRoundsOf,
  type GoalEditDraft,
} from "./goalBarModel";
import {
  goalClockSnapshot,
  goalElapsedMs,
  goalIsExecuting,
  subscribeGoalClock,
  subscribeIdleGoalClock,
} from "./goalBarClock";
import "./goalBar.css";

type Failure = { key: I18nKey };

const failureOf = (error: unknown, kind: "control" | "end"): Failure => {
  if (kind === "end") return { key: "goalFailEndNotApplied" };
  const statusCode = (error as { statusCode?: number } | null)?.statusCode;
  if (statusCode === 400) return { key: "goalFailNoGoal" };
  return { key: "goalFailNotApplied" };
};

function StatusGlyph({ status }: { status: AgentGoalStatus }) {
  switch (GOAL_STATUS_ICON[status]) {
    case "progress":
      return <CircleDot size={16} aria-hidden />;
    case "pause":
      return <Pause size={16} aria-hidden />;
    case "done":
      return <CircleCheck size={16} aria-hidden />;
    default:
      return <CircleAlert size={16} aria-hidden />;
  }
}

export function GoalBar({
  session,
  goal,
  onStop,
}: {
  session: AgentSession;
  goal: AgentGoalState;
  onStop: (sessionId: string) => Promise<void>;
}) {
  const { t } = useLocale();
  const updateSessionGoal = useAgentSessionStore((state) => state.updateSessionGoal);
  const deleteSessionGoal = useAgentSessionStore((state) => state.deleteSessionGoal);
  const [expanded, setExpanded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<Failure | null>(null);
  const [deleteArmed, setDeleteArmed] = useState(false);
  const [noteOpen, setNoteOpen] = useState(false);
  const [draft, setDraft] = useState<GoalEditDraft | null>(null);
  const announced = useRef<AgentGoalStatus | null>(null);
  const ticking = goalIsExecuting(session, goal) || (expanded && Boolean(goal.check));
  useSyncExternalStore(
    ticking ? subscribeGoalClock : subscribeIdleGoalClock,
    goalClockSnapshot,
    goalClockSnapshot,
  );
  const now = Date.now();

  const sessionId = session.id;
  const detailId = `goal-bar-detail-${sessionId}`;
  const running = ["running", "waiting_permission", "waiting_input"].includes(session.status);
  const duration = goalDurationCopy(goalElapsedMs(session, goal, now));
  const rounds = goalRoundsOf(goal);
  const canPause = goalCanPause(goal.status);
  const canResume = goalCanResume(goal.status);
  const toggleAction = canPause ? "pause" : "resume";
  const toggleLabel = t(canPause ? "goalActionPause" : "goalActionResume");
  const canEndRound = goal.status !== "done" && (running || session.status === "queued");
  const settling = goal.status === "paused" && running;
  
  
  let announcement = "";
  if (announced.current !== goal.status) {
    if (announced.current !== null) announcement = t(GOAL_STATUS_ANNOUNCEMENT[goal.status]);
    announced.current = goal.status;
  }

  const runAction = async (action: () => Promise<unknown>, kind: "control" | "end" = "control") => {
    if (busy) return;
    setBusy(true);
    setFailure(null);
    try {
      await action();
    } catch (error) {
      setFailure(failureOf(error, kind));
    } finally {
      setBusy(false);
    }
  };

  const openEditor = () => {
    setDraft({
      objective: goal.objective,
      doneWhen: goal.doneWhen ?? "",
      maxRounds: goal.maxRounds,
    });
    setDeleteArmed(false);
  };

  const draftErrors = draft ? goalEditErrors(draft) : [];
  const objectiveInvalid = draftErrors.includes("objectiveEmpty") || draftErrors.includes("objectiveTooLong");
  const saveDraft = () => {
    if (!draft || draftErrors.length) return;
    void runAction(async () => {
      await updateSessionGoal(sessionId, {
        action: "edit",
        objective: draft.objective,
        doneWhen: draft.doneWhen.trim() ? draft.doneWhen : null,
        maxRounds: draft.maxRounds ?? GOAL_DEFAULT_MAX_ROUNDS,
      });
      setDraft(null);
    });
  };

  const checkCopy = expanded && goal.check ? relativeCheck(goal.check.at, now) : null;
  const toggleDetails = () => {
    setExpanded((value) => !value);
    setDeleteArmed(false);
  };
  const removeGoal = () => {
    if (!deleteArmed) {
      setDeleteArmed(true);
      return;
    }
    void runAction(() => deleteSessionGoal(sessionId)).then(() => setDeleteArmed(false));
  };

  return (
    <section
      className="goal-bar"
      data-status={goal.status}
      aria-label={t("goalBarLabel", { objective: goal.objective })}
    >
      <div className="goal-bar__row">
        <span className="goal-bar__glyph" aria-hidden>
          <StatusGlyph status={goal.status} />
          <span className="goal-bar__dot" style={{ background: GOAL_STATUS_DOT[goal.status] }} />
        </span>
        <span className="goal-bar__phrase">{t(GOAL_STATUS_PHRASE[goal.status])}</span>
        <span className="goal-bar__objective" title={goal.objective}>
          {goal.objective}
        </span>
        <span className="goal-bar__elapsed">{t(duration.key, duration.vars)}</span>
        <div className="goal-bar__actions">
          {canPause || canResume ? (
            <button
              type="button"
              className="goal-bar__icon-button"
              aria-label={toggleLabel}
              title={toggleLabel}
              disabled={busy}
              onClick={() => void runAction(() => updateSessionGoal(sessionId, { action: toggleAction }))}
            >
              {canPause ? <Pause size={15} aria-hidden /> : <Play size={15} aria-hidden />}
            </button>
          ) : null}
          {canEndRound ? (
            <button
              type="button"
              className="goal-bar__icon-button"
              aria-label={t("goalActionEnd")}
              title={t(canPause ? "goalActionEndAndPause" : "goalActionEnd")}
              disabled={busy}
              onClick={() => void runAction(() => onStop(sessionId), "end")}
            >
              <Square size={13} fill="currentColor" aria-hidden />
            </button>
          ) : null}
          <button
            type="button"
            className="goal-bar__icon-button"
            aria-label={t(expanded ? "goalActionCollapse" : "goalActionExpand")}
            title={t(expanded ? "goalActionCollapse" : "goalActionExpand")}
            aria-expanded={expanded}
            aria-controls={expanded ? detailId : undefined}
            onClick={toggleDetails}
          >
            {expanded ? <ChevronDown size={16} aria-hidden /> : <ChevronUp size={16} aria-hidden />}
          </button>
        </div>
      </div>

      {expanded ? (
        <div className="goal-bar__detail" id={detailId}>
          {draft ? (
            <div className="goal-bar__form">
              <label className="goal-bar__field">
                <span>{t("goalEditObjective")}</span>
                <textarea
                  value={draft.objective}
                  aria-invalid={objectiveInvalid || undefined}
                  onChange={(event) => setDraft({ ...draft, objective: event.target.value })}
                />
                <span className="goal-bar__count">
                  {draft.objective.length} / {GOAL_TEXT_LIMIT}
                </span>
              </label>
              <label className="goal-bar__field">
                <span>{t("goalDetailDoneWhen")}</span>
                <textarea
                  value={draft.doneWhen}
                  aria-invalid={draftErrors.includes("doneWhenTooLong") || undefined}
                  onChange={(event) => setDraft({ ...draft, doneWhen: event.target.value })}
                />
              </label>
              <p className="goal-bar__hint">{t("goalEditDoneWhenHint")}</p>
              <label className="goal-bar__field goal-bar__field--number">
                <span>{t("goalDetailRounds")}</span>
                <input
                  type="number"
                  min={1}
                  max={GOAL_MAX_ROUNDS_LIMIT}
                  value={draft.maxRounds ?? ""}
                  aria-invalid={draftErrors.includes("maxRoundsInvalid") || undefined}
                  onChange={(event) =>
                    setDraft({
                      ...draft,
                      maxRounds: event.target.value.trim() ? Number(event.target.value) : null,
                    })
                  }
                />
              </label>
              {goalLimitBelowUsed(draft, goal) ? (
                <p className="goal-bar__warn">
                  {t("goalEditLimitBelowUsed", { used: goal.rounds, max: draft.maxRounds ?? 0 })}
                </p>
              ) : null}
              {draftErrors.length > 0 ? (
                <p className="goal-bar__warn" role="alert">
                  {t(goalEditErrorKey(draftErrors[0]), { count: draft.objective.length })}
                </p>
              ) : null}
              <div className="goal-bar__buttons">
                <button
                  type="button"
                  className="goal-bar__text-button"
                  onClick={saveDraft}
                  disabled={busy || draftErrors.length > 0}
                >
                  {t("goalActionSave")}
                </button>
                <button
                  type="button"
                  className="goal-bar__text-button"
                  onClick={() => setDraft(null)}
                  disabled={busy}
                >
                  {t("goalActionCancel")}
                </button>
              </div>
            </div>
          ) : (
            <>
              <DetailBlock label={t("goalDetailDoneWhen")}>
                <span data-empty={goal.doneWhen ? undefined : "true"}>
                  {goal.doneWhen ?? t("goalEmptyDoneWhen")}
                </span>
              </DetailBlock>
              <DetailBlock label={t("goalDetailRounds")}>
                <span className="goal-bar__numbers" data-warn={rounds.overLimit || undefined}>
                  {t("goalRoundsUsed", { used: rounds.used, max: rounds.max })}
                </span>
                {goal.idleRounds > 0 ? (
                  <span className="goal-bar__aside">
                    {t("goalRoundsIdle", { n: goal.idleRounds })}
                  </span>
                ) : null}
                {rounds.overLimit ? (
                  <span className="goal-bar__aside" data-warn="true">
                    {t("goalRoundsOverLimit")}
                  </span>
                ) : null}
              </DetailBlock>
              <DetailBlock
                label={t(goal.status === "done" ? "goalDetailEvidence" : "goalDetailCheck")}
              >
                {goal.check ? (
                  <>
                    <span className="goal-bar__note" id={`${detailId}-note`} data-open={noteOpen || undefined}>
                      {goal.check.note}
                    </span>
                    <button
                      type="button"
                      className="goal-bar__inline-button"
                      aria-expanded={noteOpen}
                      aria-controls={`${detailId}-note`}
                      onClick={() => setNoteOpen((value) => !value)}
                    >
                      {t(noteOpen ? "goalActionCollapseNote" : "goalActionShowFullNote")}
                    </button>
                    <span className="goal-bar__aside">
                      {checkCopy ? t(checkCopy.key, checkCopy.vars) : null}
                    </span>
                  </>
                ) : (
                  <span data-empty="true">{t("goalEmptyCheck")}</span>
                )}
              </DetailBlock>
              {goal.status === "paused" || goal.status === "blocked" ? (
                <DetailBlock label={t("goalDetailReason")}>
                  <span>{goal.reason ?? ""}</span>
                  {settling ? (
                    <span className="goal-bar__aside">{t("goalRoundSettling")}</span>
                  ) : null}
                </DetailBlock>
              ) : null}
              <div className="goal-bar__buttons">
                <button
                  type="button"
                  className="goal-bar__text-button"
                  onClick={deleteArmed ? () => setDeleteArmed(false) : openEditor}
                  disabled={busy}
                >
                  {t(deleteArmed ? "goalActionCancel" : "goalActionEdit")}
                </button>
                <button
                  type="button"
                  className="goal-bar__text-button"
                  data-armed={deleteArmed || undefined}
                  onClick={removeGoal}
                  disabled={busy}
                >
                  {t(deleteArmed ? "goalActionDeleteConfirm" : "goalActionDelete")}
                </button>
              </div>
            </>
          )}
        </div>
      ) : null}

      {failure ? (
        <p className="goal-bar__failure" role="alert">
          <CircleAlert size={12} aria-hidden />
          <span>{t(failure.key)}</span>
        </p>
      ) : null}
      <span className="goal-bar__live" aria-live="polite">
        {announcement}
      </span>
    </section>
  );
}

function DetailBlock({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="goal-bar__block">
      <span className="goal-bar__label">{label}</span>
      <span className="goal-bar__value">{children}</span>
    </div>
  );
}

function goalEditErrorKey(
  error: "objectiveEmpty" | "objectiveTooLong" | "doneWhenTooLong" | "maxRoundsInvalid",
): I18nKey {
  switch (error) {
    case "objectiveEmpty":
      return "goalEditObjectiveEmpty";
    case "objectiveTooLong":
      return "goalEditObjectiveTooLong";
    case "doneWhenTooLong":
      return "goalEditDoneWhenTooLong";
    default:
      return "goalEditMaxRoundsInvalid";
  }
}


function relativeCheck(at: string, now: number): { key: I18nKey; vars?: Record<string, number> } {
  const parsed = Date.parse(at);
  if (!Number.isFinite(parsed)) return { key: "goalCheckJustNow" };
  const minutes = Math.floor(Math.max(0, now - parsed) / 60_000);
  if (minutes < 1) return { key: "goalCheckJustNow" };
  if (minutes < 60) return { key: "goalCheckMinutesAgo", vars: { n: minutes } };
  return { key: "goalCheckHoursAgo", vars: { h: Math.floor(minutes / 60) } };
}
