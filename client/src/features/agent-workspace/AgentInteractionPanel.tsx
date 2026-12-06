import {
  Disclosure,
  DisclosureButton,
  DisclosurePanel,
} from "@headlessui/react";
import {
  ArrowDown,
  Check,
  ChevronRight,
  MessageCircle,
  MessageCircleQuestion,
  X,
} from "@/shared/ui/icons";
import {
  ArrowUpRight,
  ListTodo,
  PenLine,
} from "lucide-react";
import "./agentControls.css";
import { createContext, useContext, useCallback, useId, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import {
  type AgentInteraction,
  type AgentInteractionReply,
  type AgentPlan,
  type AgentSession,
  type HumanQuestion,
} from "../../adapters/transport/agentRuntime";
import { subscribe } from "../../adapters/transport/runtimeEventBus";
import { useLocale } from "../../shared/hooks/useLocale";
import {
  scheduleSessionRefresh,
  useAgentSessionStore,
} from "./state/agentSessionStore";
import { MarkdownRenderer } from "../../shared/ui/markdown/MarkdownRenderer";
import { isUnsupportedSessionBackend } from "./synaxSessionTypes";

import type { ConversationController } from "./state/conversationController";
import { useScopedConversationValue } from "./state/useConversationState";
import { LoadingIcon } from "@/shared/ui/ui/LoadingIcon";
import { createFrameCoalescer, listen } from "../../shared/core/dom";






const INTERACTION_SUBSCRIPTION_SNAPSHOT = 0;
function interactionSubscriptionSnapshot(): number {
  return INTERACTION_SUBSCRIPTION_SNAPSHOT;
}
const noopRelease = () => {};

interface InteractionSessionScope {
  controller: ConversationController;
  
  onAnswered?: () => void;
}
const InteractionSessionContext = createContext<InteractionSessionScope | undefined>(undefined);
export function InteractionSessionProvider({ controller, onAnswered, children }: { controller: ConversationController; onAnswered?: () => void; children: ReactNode }) {
  const scope = useMemo(() => ({ controller, onAnswered }), [controller, onAnswered]);
  return <InteractionSessionContext.Provider value={scope}>{children}</InteractionSessionContext.Provider>;
}

function useInteractionActions() {
  const scope = useContext(InteractionSessionContext);
  const controller = scope?.controller;
  const onAnswered = scope?.onAnswered;
  const globalReply = useAgentSessionStore(s => s.replyInteraction);
  const globalRefresh = useAgentSessionStore(s => s.refreshInteractions);
  return useMemo(() => ({
    controller,
    replyInteraction: controller
      ? async (sessionId: string, id: string, body: AgentInteractionReply) => {
          if (sessionId !== controller.sessionId) throw new Error("Interaction belongs to another conversation.");
          await controller.replyInteraction(id, body);
          onAnswered?.();
        } : globalReply,
    refreshInteractions: controller
      ? async (sessionId: string) => { if (sessionId === controller.sessionId) await controller.refreshInteractions(); }
      : globalRefresh,
  }), [controller, onAnswered, globalReply, globalRefresh]);
}

const inputClass = "agent-request-input";
const buttonClass = "agent-request-action";

function AskMarkdown({ content }: { content: string }) {
  return (
    <MarkdownRenderer
      content={content}
      className="agent-request-markdown"
      conversationClass={false}
    />
  );
}

type Answers = NonNullable<AgentInteractionReply["answers"]>;
type AnswerValue = Answers[string];


function historyAnswerText(
  question: HumanQuestion,
  value: AnswerValue | undefined,
  skipped: boolean,
  zh: boolean,
): string {
  if (skipped)
    return zh ? "已跳过 · 按推荐继续" : "Skipped · used the recommendation";
  if (value === undefined) return "—";
  if (Array.isArray(value))
    return value
      .map(
        (item) =>
          question.options?.find((option) => option.value === item)?.label ??
          item,
      )
      .join(", ");
  if (typeof value === "boolean") return value ? (zh ? "是" : "Yes") : zh ? "否" : "No";
  return (
    question.options?.find((option) => option.value === value)?.label ??
    String(value)
  );
}

type HistoryTone =
  | "saved"
  | "revision"
  | "executing"
  | "skipped"
  | "cancelled"
  | "answered";



function historyState(
  interaction: AgentInteraction,
  reply: AgentInteractionReply | null,
  zh: boolean,
): { tone: HistoryTone; status: string } {
  const action = reply?.action;
  const skipped = reply?.skipped?.length ?? 0;
  if (action === "save")
    return {
      tone: "saved",
      status: zh ? "已保存，可稍后执行" : "Saved for later execution",
    };
  if (action === "revise")
    return {
      tone: "revision",
      status: zh ? "已请求修改" : "Revision requested",
    };
  if (action === "execute")
    return {
      tone: "executing",
      status: zh ? "已开始执行" : "Execution started",
    };
  if (action === "skip")
    return {
      tone: "skipped",
      status: zh
        ? "已跳过 · 按推荐继续"
        : "Skipped · used the recommendation",
    };
  if (skipped > 0)
    return {
      tone: "skipped",
      status: zh
        ? `已提交 · 跳过 ${skipped} 题`
        : `Submitted · ${skipped} skipped`,
    };
  if (interaction.status === "cancelled")
    return {
      tone: "cancelled",
      status: interaction.request.plan
        ? zh
          ? "暂不执行"
          : "Deferred"
        : zh
          ? "已取消"
          : "Cancelled",
    };
  return { tone: "answered", status: zh ? "已回答" : "Answered" };
}

function PlanDetails({
  plan,
  zh,
  showTitle = true,
}: {
  plan: AgentPlan;
  zh: boolean;
  showTitle?: boolean;
}) {
  const sections: [string, string[]][] = [
    [zh ? "验收标准" : "Acceptance criteria", plan.acceptanceCriteria],
    [zh ? "假设" : "Assumptions", plan.assumptions],
    [zh ? "风险" : "Risks", plan.risks],
  ];
  return (
    <div className="agent-plan-details">
      {showTitle && <h4>{plan.title}</h4>}
      <p className="agent-plan-objective">{plan.objective}</p>
      <ol className="agent-plan-steps">
        {plan.steps.map((step, index) => (
          <li key={step.id}>
            <span className="agent-plan-step-number">
              {String(index + 1).padStart(2, "0")}
            </span>
            <details className="agent-plan-step">
              <summary>
                {step.title}
                <ChevronRight size={13} aria-hidden />
              </summary>
              <div>
                <p>{step.description}</p>
                {step.dependsOn.length > 0 && (
                  <p className="agent-plan-meta">
                    {zh ? "依赖：" : "Depends on: "}
                    {step.dependsOn.join(", ")}
                  </p>
                )}
                {step.expectedFiles.length > 0 && (
                  <ul className="agent-plan-files">
                    {step.expectedFiles.map((file) => (
                      <li key={file}>{file}</li>
                    ))}
                  </ul>
                )}
              </div>
            </details>
          </li>
        ))}
      </ol>
      <div className="agent-plan-supplement">
        {sections.map(
          ([title, entries]) =>
            entries.length > 0 && (
              <details key={title}>
                <summary>
                  {title}
                  <span>{entries.length}</span>
                  <ChevronRight size={12} aria-hidden />
                </summary>
                <ul>
                  {entries.map((item, index) => (
                    <li key={index}>
                      {item}
                      {entries === plan.acceptanceCriteria &&
                        plan.humanAcceptanceCriteria?.includes(item) && (
                          <span className="text-warning">
                            {zh ? "（需用户确认）" : " (user confirmation)"}
                          </span>
                        )}
                    </li>
                  ))}
                </ul>
              </details>
            ),
        )}
      </div>
    </div>
  );
}

function InteractionForm({
  interaction,
  disabled,
}: {
  interaction: AgentInteraction;
  disabled: boolean;
}) {
  const { locale } = useLocale();
  const zh = locale === "zh";
  const formId = useId();
  const [values, setValues] = useState<Answers>({});
  
  const [skipped, setSkipped] = useState<Record<string, boolean>>({});
  const [questionIndex, setQuestionIndex] = useState(0);
  

  const focusNextQuestion = useRef(false);
  const [otherEnabled, setOtherEnabled] = useState<Record<string, boolean>>({});
  const [otherValues, setOtherValues] = useState<Record<string, string>>({});
  const [serverError, setServerError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const submittingRef = useRef(false);
  const { replyInteraction, refreshInteractions } = useInteractionActions();
  const isPlan = interaction.kind === "plan_approval";
  const questions = interaction.request.questions ?? [];
  const paginated = !isPlan && questions.length > 1;
  const visibleQuestions = paginated
    ? questions.slice(questionIndex, questionIndex + 1)
    : questions;
  const hasNextQuestion = paginated && questionIndex < questions.length - 1;

  function goToQuestion(next: number) {
    if (next === questionIndex) return;
    focusNextQuestion.current = true;
    setQuestionIndex(next);
  }

  function isQuestionReady(question: HumanQuestion): boolean {
    if (skipped[question.id]) return true;
    let value = values[question.id];
    if (typeof value === "string") value = value.trim();

    if (otherEnabled[question.id]) {
      const other = otherValues[question.id]?.trim();
      if (!other) return false;
      value =
        question.type === "multi_select"
          ? [...new Set([...(Array.isArray(value) ? value : []), other])]
          : other;
    }

    const empty =
      value === undefined ||
      value === "" ||
      (Array.isArray(value) && value.length === 0);
    if (empty) return !question.required;

    const size =
      question.type === "number"
        ? Number(value)
        : (question.type === "text" || question.type === "textarea") &&
            typeof value === "string"
          ? value.length
          : question.type === "multi_select" && Array.isArray(value)
            ? value.length
            : undefined;

    if (question.type === "number" && !Number.isFinite(size)) return false;
    return !(
      size !== undefined &&
      ((question.min !== undefined && size < question.min) ||
        (question.max !== undefined && size > question.max))
    );
  }

  const currentQuestionsReady = visibleQuestions.every(isQuestionReady);
  const allQuestionsReady = questions.every(isQuestionReady);
  const primaryActionDisabled =
    disabled ||
    submitting ||
    !(isPlan ? allQuestionsReady : currentQuestionsReady);

  const update = (id: string, value: Answers[string]) => {
    
    setSkipped((current) => {
      if (!current[id]) return current;
      const next = { ...current };
      delete next[id];
      return next;
    });
    setValues((current) => ({ ...current, [id]: value }));
  };

  function collectAnswers(
    questionsToValidate = questions,
    skippedNow: Record<string, boolean> = skipped,
  ): Answers | null {
    const answers: Answers = {};
    const invalid: Record<string, string> = {};
    for (const question of questionsToValidate) {
      if (skippedNow[question.id]) continue;
      let value = values[question.id];
      if (typeof value === "string") value = value.trim();
      if (otherEnabled[question.id]) {
        const other = otherValues[question.id]?.trim();
        if (!other) {
          invalid[question.id] = zh
            ? "请填写其他选项"
            : "Enter an other option";
          continue;
        }
        value =
          question.type === "multi_select"
            ? [...new Set([...(Array.isArray(value) ? value : []), other])]
            : other;
      }
      const empty =
        value === undefined ||
        value === "" ||
        (Array.isArray(value) && value.length === 0);
      if (empty) {
        if (question.required) invalid[question.id] = zh ? "必填" : "Required";
        continue;
      }
      if (question.type === "number") {
        value = Number(value);
        if (!Number.isFinite(value)) {
          invalid[question.id] = zh
            ? "请输入有效数字"
            : "Enter a finite number";
          continue;
        }
      }
      const size =
        question.type === "number" && typeof value === "number"
          ? value
          : (question.type === "text" || question.type === "textarea") &&
              typeof value === "string"
            ? value.length
            : question.type === "multi_select" && Array.isArray(value)
              ? value.length
              : undefined;
      if (
        size !== undefined &&
        ((question.min !== undefined && size < question.min) ||
          (question.max !== undefined && size > question.max))
      ) {
        invalid[question.id] = zh
          ? `超出范围（最小 ${question.min ?? "—"}，最大 ${question.max ?? "—"}）`
          : `Out of bounds (min ${question.min ?? "—"}, max ${question.max ?? "—"})`;
      } else {
        answers[question.id] = value;
      }
    }
    if (Object.keys(invalid).length) {
      if (paginated) {
        goToQuestion(
          questions.findIndex((question) => invalid[question.id]),
        );
      }
      return null;
    }
    return answers;
  }

  async function reply(
    action: AgentInteractionReply["action"],
    skippedNow: Record<string, boolean> = skipped,
  ) {
    if (disabled || submittingRef.current) return;
    const answers =
      action === "submit" ? collectAnswers(questions, skippedNow) : undefined;
    if (answers === null) return;
    const skippedIds = questions
      .filter((question) => skippedNow[question.id])
      .map((question) => question.id);
    
    const effectiveAction =
      action === "submit" && skippedIds.length === questions.length
        ? "skip"
        : action;
    submittingRef.current = true;
    setSubmitting(true);
    setServerError(null);
    try {
      await replyInteraction(interaction.sessionId, interaction.id, {
        revision: interaction.revision,
        action: effectiveAction,
        ...(answers && Object.keys(answers).length ? { answers } : {}),
        ...(effectiveAction === "submit" && skippedIds.length
          ? { skipped: skippedIds }
          : {}),
      });
    } catch (error) {
      setServerError(error instanceof Error ? error.message : String(error));
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  }

  function skipCurrentQuestion() {
    if (disabled || submittingRef.current) return;
    
    if (!paginated) {
      void reply("skip");
      return;
    }
    const question = questions[questionIndex];
    if (!question) return;
    const next = { ...skipped, [question.id]: true };
    setSkipped(next);
    setOtherEnabled((current) => ({ ...current, [question.id]: false }));
    if (questionIndex < questions.length - 1) {
      goToQuestion(questionIndex + 1);
      return;
    }
    
    void reply("submit", next);
  }

  function questionInput(question: HumanQuestion) {
    const value = values[question.id];
    const id = `${formId}-${question.id}`;
    const common = {
      id,
      "aria-label": question.label,
      "aria-required": Boolean(question.required),
      className: inputClass,
    };
    if (question.type === "single_select" || question.type === "multi_select") {
      const multiple = question.type === "multi_select";
      const selected = Array.isArray(value) ? value : [];
      return (
        <div className="agent-request-choices">
          {(question.options ?? []).map((option, index) => {
            const checked = multiple
              ? selected.includes(option.value)
              : !otherEnabled[question.id] && value === option.value;
            return (
              <label
                key={option.value}
                className="agent-request-choice"
                data-selected={checked || undefined}
              >
                <input
                  className="sr-only"
                  type={multiple ? "checkbox" : "radio"}
                  name={id}
                  checked={checked}
                  aria-label={`${option.label}${question.recommended?.includes(option.value) ? ` (${zh ? "推荐" : "Recommended"})` : ""}`}
                  onChange={(event) => {
                    if (multiple)
                      update(
                        question.id,
                        event.target.checked
                          ? [...selected, option.value]
                          : selected.filter((item) => item !== option.value),
                      );
                    else {
                      update(question.id, option.value);
                      setOtherEnabled((current) => ({
                        ...current,
                        [question.id]: false,
                      }));
                    }
                  }}
                />
                <span className="agent-request-choice-index" aria-hidden="true">
                  {checked ? <Check size={15} /> : index + 1}
                </span>
                <div className="agent-request-choice-copy">
                  <AskMarkdown content={option.label} />
                </div>
                {question.recommended?.includes(option.value) && (
                  <span className="agent-request-choice-recommended">
                    {zh ? "推荐" : "Recommended"}
                  </span>
                )}
                <ChevronRight
                  size={18}
                  aria-hidden="true"
                  className="agent-request-choice-arrow"
                />
              </label>
            );
          })}
          {

}
          <label
            className="agent-request-choice agent-request-choice--other"
            data-selected={otherEnabled[question.id] || undefined}
          >
            <input
              className="sr-only"
              type={multiple ? "checkbox" : "radio"}
              name={id}
              checked={Boolean(otherEnabled[question.id])}
              aria-label={zh ? "其他" : "Other"}
              onChange={(event) =>
                setOtherEnabled((current) => ({
                  ...current,
                  [question.id]: event.target.checked,
                }))
              }
            />
            <span className="agent-request-choice-index" aria-hidden="true">
              <PenLine size={14} />
            </span>
            <span className="agent-request-choice-copy">
              {zh ? "其他" : "Other"}
            </span>
            <ChevronRight
              size={18}
              aria-hidden="true"
              className="agent-request-choice-arrow"
            />
          </label>
          {otherEnabled[question.id] && (
            <input
              {...common}
              aria-label={`${question.label} — ${zh ? "其他" : "Other"}`}
              value={otherValues[question.id] ?? ""}
              onChange={(event) =>
                setOtherValues((current) => ({
                  ...current,
                  [question.id]: event.target.value,
                }))
              }
            />
          )}
        </div>
      );
    }
    if (question.type === "boolean") {
      return (
        <div className="agent-request-choices agent-request-choices--compact">
          {[
            ["true", zh ? "是" : "Yes"],
            ["false", zh ? "否" : "No"],
          ].map(([choice, label], index) => {
            const checked =
              typeof value === "boolean" && String(value) === choice;
            return (
              <label
                key={choice}
                className="agent-request-choice"
                data-selected={checked || undefined}
              >
                <input
                  className="sr-only"
                  type="radio"
                  name={id}
                  value={choice}
                  checked={checked}
                  aria-label={label}
                  onChange={() => update(question.id, choice === "true")}
                />
                <span className="agent-request-choice-index" aria-hidden="true">
                  {checked ? <Check size={15} /> : index + 1}
                </span>
                <span className="agent-request-choice-copy">{label}</span>
                <ChevronRight
                  size={18}
                  aria-hidden="true"
                  className="agent-request-choice-arrow"
                />
              </label>
            );
          })}
        </div>
      );
    }
    if (question.type === "textarea") {
      return (
        <textarea
          {...common}
          rows={3}
          minLength={question.min}
          maxLength={question.max}
          value={typeof value === "string" ? value : ""}
          onChange={(event) => update(question.id, event.target.value)}
        />
      );
    }
    return (
      <input
        {...common}
        type={question.type}
        step={question.type === "number" ? "any" : undefined}
        min={question.type === "number" ? question.min : undefined}
        max={question.type === "number" ? question.max : undefined}
        minLength={question.type === "text" ? question.min : undefined}
        maxLength={question.type === "text" ? question.max : undefined}
        value={
          typeof value === "string" || typeof value === "number" ? value : ""
        }
        onChange={(event) => update(question.id, event.target.value)}
      />
    );
  }

  return (
    <form
      noValidate
      aria-labelledby={`${formId}-title`}
      aria-busy={submitting}
      onSubmit={(event) => {
        event.preventDefault();
        if (primaryActionDisabled || submittingRef.current) return;
        if (hasNextQuestion) {
          if (collectAnswers(visibleQuestions) !== null) {
            goToQuestion(questionIndex + 1);
          }
        } else {
          void reply("submit");
        }
      }}
      className="agent-request-surface"
    >
      <header className="agent-request-header">
        <span className="agent-interaction-icon" aria-hidden>
          {isPlan ? <ListTodo size={15} /> : <MessageCircle size={15} />}
        </span>
        <div className="agent-request-heading">
          <span className="agent-interaction-eyebrow">
            {isPlan
              ? zh
                ? "计划 · 待确认"
                : "PLAN · READY FOR REVIEW"
              : zh
                ? "需要你的意见"
                : "YOUR INPUT"}
            <span>v{interaction.revision}</span>
          </span>
          <h3 id={`${formId}-title`} className="agent-request-title">
            {interaction.request.title}
          </h3>
        </div>
        {submitting && (
          <LoadingIcon size={18} className="shrink-0 text-muted-foreground" aria-hidden />
        )}
        <button
          type="button"
          className="agent-request-close"
          aria-label={
            isPlan
              ? zh
                ? "取消"
                : "Cancel"
              : zh
                ? "取消请求"
                : "Cancel request"
          }
          title={
            isPlan
              ? zh
                ? "取消"
                : "Cancel"
              : zh
                ? "取消请求"
                : "Cancel request"
          }
          disabled={disabled || submitting}
          onClick={() => void reply("cancel")}
        >
          <X size={15} aria-hidden="true" />
        </button>
        <span role="status" className="sr-only">
          {submitting
            ? zh
              ? "正在提交"
              : "Submitting…"
            : zh
              ? "等待确认"
              : "Needs your input"}
        </span>
      </header>
      <fieldset
        disabled={disabled || submitting}
        className="agent-request-fields"
      >
        <div className="agent-request-body space-y-3">
          {isPlan && interaction.request.plan && (
            <PlanDetails
              plan={interaction.request.plan}
              zh={zh}
              showTitle={
                interaction.request.plan.title !== interaction.request.title
              }
            />
          )}
          {paginated && (
            <p
              className="text-xs text-muted-foreground"
              aria-live="polite"
              aria-atomic="true"
            >
              {zh
                ? `第 ${questionIndex + 1} / ${questions.length} 题`
                : `Question ${questionIndex + 1} of ${questions.length}`}
            </p>
          )}
          {visibleQuestions.map((question) => (
            <fieldset
              key={question.id}
              ref={
                paginated
                  ? (node) => {
                      
                      
                      if (!node || !focusNextQuestion.current) return;
                      focusNextQuestion.current = false;
                      node.focus();
                    }
                  : undefined
              }
              tabIndex={paginated ? -1 : undefined}
            >
              <legend className="agent-request-label">
                <AskMarkdown content={question.label} />
                {question.required ? (
                  <span className="agent-request-required">*</span>
                ) : null}
                {skipped[question.id] ? (
                  <span className="agent-request-skipped">
                    {zh ? "已跳过" : "Skipped"}
                  </span>
                ) : null}
              </legend>
              {questionInput(question)}
            </fieldset>
          ))}
        </div>
        <footer className="agent-request-footer">
          {isPlan && (
            <p className="text-[11px] leading-relaxed text-muted-foreground">
              {zh
                ? "确认后按计划开始工作。如需修改，请先取消，再发送修改意见。"
                : "Start working from this plan. To request changes, cancel first, then send your feedback."}
            </p>
          )}
          <div className="agent-request-footer-actions">
            {paginated && (
              <button
                type="button"
                className={buttonClass}
                disabled={questionIndex === 0}
                onClick={() => {
                  goToQuestion(questionIndex - 1);
                }}
              >
                {zh ? "上一步" : "Previous"}
              </button>
            )}
            {isPlan && (
              <button
                type="button"
                className={buttonClass}
                onClick={() => void reply("cancel")}
              >
                {zh ? "暂不执行" : "Not now"}
              </button>
            )}
            {!isPlan && (
              <button
                type="button"
                className={`${buttonClass} agent-request-skip`}
                title={
                  paginated
                    ? undefined
                    : zh
                      ? "跳过作答，Agent 按推荐意图继续"
                      : "Skip answering; the agent proceeds with its recommendation"
                }
                onClick={skipCurrentQuestion}
              >
                {paginated
                  ? zh
                    ? "跳过此题"
                    : "Skip this question"
                  : zh
                    ? "跳过"
                    : "Skip"}
              </button>
            )}
            <button
              type={isPlan ? "button" : "submit"}
              className={`${buttonClass} agent-request-primary`}
              disabled={primaryActionDisabled}
              onClick={isPlan ? () => void reply("execute") : undefined}
            >
              {isPlan
                ? zh
                  ? "开始执行"
                  : "Start execution"
                : hasNextQuestion
                  ? zh
                    ? "下一步"
                    : "Next"
                  : zh
                    ? "提交回答"
                    : "Submit answers"}
              {isPlan && <ArrowUpRight size={14} aria-hidden />}
            </button>
          </div>
          {serverError && (
            <div role="alert" className="space-y-1 text-xs text-danger">
              <p className="break-words">{serverError}</p>
              <button
                type="button"
                className={buttonClass}
                onClick={() => void refreshInteractions(interaction.sessionId)}
              >
                {zh ? "重新加载请求" : "Reload requests"}
              </button>
            </div>
          )}
        </footer>
      </fieldset>
    </form>
  );
}

function InteractionHistory({
  interaction,
  zh,
}: {
  interaction: AgentInteraction;
  zh: boolean;
}) {
  const session = useAgentSessionStore((s) =>
    s.sessions.find((item) => item.id === interaction.sessionId),
  );
  const sendSessionMessage = useAgentSessionStore((s) => s.sendSessionMessage);
  const [starting, setStarting] = useState(false);
  const startingRef = useRef(false);
  const [startError, setStartError] = useState("");
  const currentPlan = session?.sessionMetadata?.plan;
  const canExecute = Boolean(
    interaction.request.plan &&
    currentPlan?.revision === interaction.revision &&
    currentPlan.status === "saved" &&
    session &&
    ["completed", "interrupted", "failed", "idle"].includes(session.status),
  );
  const execute = async () => {
    if (!canExecute || startingRef.current) return;
    startingRef.current = true;
    setStarting(true);
    setStartError("");
    try {
      await sendSessionMessage(interaction.sessionId, {
        message: zh
          ? `执行已保存的计划 v${interaction.revision}：${interaction.request.title}。`
          : `Execute saved plan v${interaction.revision}: ${interaction.request.title}.`,
      });
    } catch (error) {
      setStartError(error instanceof Error ? error.message : String(error));
    } finally {
      startingRef.current = false;
      setStarting(false);
    }
  };
  const reply = interaction.response;
  const skippedIds = reply?.skipped ?? [];
  const { tone, status } = historyState(interaction, reply, zh);
  const summaryLabel = `${interaction.request.title} v${interaction.revision} — ${status}`;
  return (
    <Disclosure
      as="div"
      className="agent-history-item agent-interaction-record"
      data-tone={tone}
    >
      <DisclosureButton
        className="agent-interaction-summary"
        aria-label={summaryLabel}
        title={summaryLabel}
      >
        <span className="agent-interaction-icon" aria-hidden>
          {interaction.kind === "plan_approval" ? (
            <ListTodo size={13} />
          ) : (
            <MessageCircleQuestion size={13} />
          )}
        </span>
        <span className="agent-history-item-title">
          {interaction.request.title}
        </span>
        <span className="agent-history-status" data-tone={tone}>
          {status}
        </span>
        <ChevronRight
          size={12}
          aria-hidden
          className="agent-history-item-arrow"
        />
      </DisclosureButton>
      <DisclosurePanel className="agent-history-detail">
        {interaction.request.plan && (
          <PlanDetails
            plan={interaction.request.plan}
            zh={zh}
            showTitle={false}
          />
        )}
        <dl className="agent-history-answers">
          {interaction.request.questions?.map((question) => {
            const value = reply?.answers?.[question.id];
            const wasSkipped = skippedIds.includes(question.id);
            return (
              <div
                key={question.id}
                className="agent-history-answer"
                data-unanswered={(value === undefined && !wasSkipped) || undefined}
                data-skipped={wasSkipped || undefined}
              >
                <dt>{question.label}</dt>
                <dd>{historyAnswerText(question, value, wasSkipped, zh)}</dd>
              </div>
            );
          })}
        </dl>
        {canExecute && (
          <div className="agent-saved-plan-actions">
            <span>{zh ? "准备好后，随时开始。" : "Ready when you are."}</span>
            <button
              type="button"
              className={`${buttonClass} agent-request-primary`}
              disabled={starting}
              onClick={() => void execute()}
            >
              {starting && <LoadingIcon size={13} />}
              {zh ? "开始执行" : "Start execution"}
              <ArrowUpRight size={14} />
            </button>
          </div>
        )}
        {startError && (
          <p role="alert" className="text-xs text-danger">
            {startError}
          </p>
        )}
        {
}
        {interaction.kind === "plan_approval" && reply?.message && (
          <p className="agent-history-message">{reply.message}</p>
        )}
      </DisclosurePanel>
    </Disclosure>
  );
}

export function InteractionCard({
  interaction,
  disabled = false,
}: {
  interaction: AgentInteraction;
  disabled?: boolean;
}) {
  const { locale } = useLocale();
  return (
    <article
      className="session-inline-interaction"
      id={`interaction-${interaction.id}`}
      tabIndex={-1}
    >
      {interaction.status === "pending" ? (
        <InteractionForm
          key={`${interaction.id}:${interaction.revision}`}
          interaction={interaction}
          disabled={disabled}
        />
      ) : (
        <InteractionHistory interaction={interaction} zh={locale === "zh"} />
      )}
    </article>
  );
}

export function AgentInteractionPanel({
  session,
  compact = false,
  dock = false,
}: {
  session: AgentSession;
  compact?: boolean;
  dock?: boolean;
}) {
  const { locale } = useLocale();
  const zh = locale === "zh";
  const { controller, refreshInteractions } = useInteractionActions();
  const globalState = useAgentSessionStore((s) => controller ? null : s.interactionState);
  const selectedSessionId = useAgentSessionStore((s) => controller ? null : s.selectedSessionId);
  const items = useScopedConversationValue(controller, s => s.interactions);
  const loading = useScopedConversationValue(controller, s => s.interactionLoading);
  const error = useScopedConversationValue(controller, s => s.interactionError);
  const scopedState = useMemo(() => controller ? {
    sessionId: controller.sessionId, items: items ?? [], loading: loading ?? false, error: error ?? null,
  } : null, [controller, items, loading, error]);
  const state = controller ? scopedState : globalState;
  const [jumpTargetId, setJumpTargetId] = useState<string | null>(null);
  const unsupportedBackend = isUnsupportedSessionBackend(session);

  
  
  
  const syncInteractions = useCallback(() => {
    if (!controller && !unsupportedBackend && selectedSessionId === session.id)
      void refreshInteractions(session.id);
    return noopRelease;
  }, [
    controller,
    unsupportedBackend,
    selectedSessionId,
    session.id,
    session.status,
    session.updatedAt,
    refreshInteractions,
  ]);
  useSyncExternalStore(
    syncInteractions,
    interactionSubscriptionSnapshot,
    interactionSubscriptionSnapshot,
  );

  const subscribeInteractionEvents = useCallback(() => {
    if (unsupportedBackend || controller) return noopRelease;
    
    const schedule = () => scheduleSessionRefresh(session.id, "interactions");
    const onEvent = (event: MessageEvent) => {
      try {
        if (
          (JSON.parse(event.data) as { sessionId?: string }).sessionId ===
          session.id
        )
          schedule();
      } catch {
      }
    };
    return subscribe({
      onConnect: schedule,
      events: { session_changed: onEvent, session_step_completed: onEvent },
    });
  }, [unsupportedBackend, session.id, controller]);
  useSyncExternalStore(
    subscribeInteractionEvents,
    interactionSubscriptionSnapshot,
    interactionSubscriptionSnapshot,
  );

  const findInteractionTarget = useCallback((itemId: string) => {
    const card = document.getElementById(`interaction-${itemId}`);
    return (
      card ??
      document.getElementById(`session-entry-interaction-${itemId}`) ??
      null
    );
  }, []);

  
  
  
  
  const bindJumpTarget = (node: HTMLElement | null) => {
    if (!node || !jumpTargetId) return;
    const sync = () => {
      const target = findInteractionTarget(jumpTargetId);
      setJumpTargetId((previous) =>
        previous === jumpTargetId
          ? target && target.isConnected
            ? jumpTargetId
            : null
          : previous,
      );
    };
    const nextFrame = createFrameCoalescer(sync);
    nextFrame.schedule();
    const timer = window.setTimeout(sync, 600);
    const stopScroll = listen(window, "scroll", sync, { capture: true });
    const stopResize = listen(window, "resize", sync);
    return () => {
      nextFrame.cancel();
      window.clearTimeout(timer);
      stopScroll?.();
      stopResize?.();
    };
  };

  const revealInteraction = useCallback(
    (itemId: string) => {
      setJumpTargetId(itemId);
      const target = findInteractionTarget(itemId);
      if (!target) {
        void refreshInteractions(session.id);
        return;
      }
      try {
        target.scrollIntoView({
          block: "center",
          behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches
            ? "auto"
            : "smooth",
        });
      } catch {
        target.scrollIntoView();
      }
      
      target.focus?.({ preventScroll: true });
    },
    [findInteractionTarget, refreshInteractions, session.id],
  );

  if (unsupportedBackend) return null;
  const current = state?.sessionId === session.id ? state : null;
  const pending =
    current?.items.filter((item) => item.status === "pending") ?? [];
  
  const answering = pending.slice(0, 1);
  const waiting = session.status === "waiting_input" || pending.length > 0;
  const visibleItems = current?.items ?? [];
  if (dock && !current?.error && !pending.length) return null;
  if (
    !dock &&
    !waiting &&
    !current?.error &&
    (compact || !visibleItems.length)
  )
    return null;
  return (
    <section
      ref={bindJumpTarget}
      aria-label={zh ? "待处理请求" : "Agent requests"}
      className={`agent-controls-stack${dock ? " agent-controls-stack--dock" : ""}`}
    >
      {current?.error && (
        <div role="alert" className="agent-interaction-error">
          <p>{current.error}</p>
          <button
            type="button"
            className={buttonClass}
            onClick={() => void refreshInteractions(session.id)}
          >
            {zh ? "重新加载" : "Retry loading"}
          </button>
        </div>
      )}
      {waiting && pending.length === 0 && (
        <p role="status" className="px-2 text-xs text-muted-foreground">
          {zh ? "正在加载提问…" : "Loading requests…"}
        </p>
      )}
      {dock
        ? answering.map((item) => (
            <InteractionCard
              key={`${item.id}:${item.revision}`}
              interaction={item}
              disabled={session.status === "cancelled"}
            />
          ))
        : compact
        ? pending.map((item) => {
            const jumping = jumpTargetId === item.id;
            return (
            <button
              key={item.id}
              type="button"
              className="agent-pending-jump"
              data-jumping={jumping ? "true" : undefined}
              aria-expanded={jumping}
              onClick={() => revealInteraction(item.id)}
            >
              <MessageCircle size={14} />
              <span>
                {item.kind === "plan_approval"
                  ? zh
                    ? "计划待确认"
                    : "Plan ready for review"
                  : zh
                    ? "有问题需要你回答"
                    : "Your input is needed"}
              </span>
              {jumping ? <ArrowUpRight size={14} /> : <ArrowDown size={14} />}
            </button>
            );
          })
        : visibleItems.map((item) => (
            <InteractionCard
              key={`${item.id}:${item.revision}`}
              interaction={item}
              disabled={session.status === "cancelled"}
            />
          ))}
    </section>
  );
}
