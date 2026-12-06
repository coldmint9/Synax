import { useState } from "react";
import { useShallow } from "zustand/react/shallow";
import type { I18nKey } from "../../../../shared/lib/i18n";
import { Button } from "../../../../shared/ui/ui/Button";
import { Badge } from "../../../../shared/ui/ui/Display";
import { Input, TextArea } from "../../../../shared/ui/ui/Field";
import { useFlowStore } from "../../data/flow-store";
import type { FlowCardAnswers, FlowChoiceQuestion } from "../../data/flow-types";
import { FlowStamp, IconCheck, IconDown, IconEdit, IconShield, IconX } from "../flow-bits";
import { useFlowActions } from "../flow-actions";
import { useCardAction, useCardThread, useT, type CardOf, type FlowCardProps } from "./card-hooks";






function useApprovalQueue(threadId: string | undefined): string[] {
  const actions = useFlowActions();
  return useFlowStore(
    useShallow((s) => {
      const cards = s.channels[actions.channelId]?.cards;
      if (!cards || !threadId) return [];
      return Object.values(cards)
        .filter((c) => c.kind === "approval" && c.threadId === threadId && c.state === "open")
        .map((c) => c.cardId);
    }),
  );
}

const APPROVAL_OUTCOME: Record<string, I18nKey> = {
  allow: "flowAllowed",
  deny: "flowDenied",
  expired: "flowApprovalExpired",
};






export function ApprovalCard({ card }: FlowCardProps<"approval">) {
  const queue = useApprovalQueue(card.threadId);
  const open = card.state !== "resolved";
  
  const head = open && (queue[0] === card.cardId || !queue.includes(card.cardId));
  return head ? <ApprovalHead card={card} queue={queue} /> : <ApprovalLine card={card} />;
}

function ApprovalHead({ card, queue }: { card: CardOf<"approval">; queue: string[] }) {
  const t = useT();
  const actions = useFlowActions();
  const { busy, run } = useCardAction(card);
  const [allBusy, setAllBusy] = useState(false);
  const locked = Boolean(busy) || allBusy;
  const allowAll = async () => {
    setAllBusy(true);
    try {
      
      for (const cardId of queue) {
        const current = useFlowStore.getState().channels[actions.channelId]?.cards[cardId];
        if (current?.kind !== "approval" || current.state !== "open") continue;
        await actions.cardAction(current, "allow");
      }
    } catch {
      
    } finally {
      setAllBusy(false);
    }
  };
  return (
    <article className="flow-card guard" data-card-id={card.cardId}>
      <div className="hd">
        <IconShield />
        <b>{t("flowApprovalAsk")}</b>
        {queue.length > 1 && <span className="id">{t("flowApprovalQueue", { count: queue.length })}</span>}
      </div>
      <div className="bd">
        {card.data.command && <pre className="cmd">{card.data.command}</pre>}
        {card.data.why && <p className="why" title={card.data.why}>{card.data.why}</p>}
      </div>
      <div className="ft">
        <Button variant="primary" size="sm" disabled={locked} onClick={() => void run("allow")}>
          {t("flowAllow")}
        </Button>
        <Button
          variant="danger-soft"
          size="sm"
          data-tone="deny"
          disabled={locked}
          title={t("flowDenyHint")}
          onClick={() => void run("deny")}
        >
          {t("flowDeny")}
        </Button>
        {queue.length > 1 && (
          <Button variant="ghost" size="sm" disabled={locked} onClick={() => void allowAll()}>
            {t("flowAllowAll", { count: queue.length })}
          </Button>
        )}
      </div>
    </article>
  );
}


function ApprovalLine({ card }: { card: CardOf<"approval"> }) {
  const t = useT();
  const open = card.state !== "resolved";
  const outcome = open ? "wait" : card.resolution === "allow" ? "ok" : card.resolution === "deny" ? "no" : "off";
  const label = open ? t("flowApprovalQueued") : t(APPROVAL_OUTCOME[card.resolution ?? ""] ?? "flowApprovalHandled");
  const text = card.data.command ?? card.data.why;
  return (
    <div className="flow-appr" data-o={outcome} data-card-id={card.cardId}>
      <span className="mark" aria-hidden="true">
        {outcome === "ok" ? <IconCheck /> : outcome === "no" ? <IconX /> : <i />}
      </span>
      <code title={text}>{text}</code>
      <span className="lbl" role="status">{label}</span>
    </div>
  );
}






export function ChoiceCard({ card }: FlowCardProps<"choice">) {
  const questions = card.data.questions ?? [];
  if (!questions.length) return <ChoicePick card={card} />;
  return questions.length === 1 && isPick(questions[0]) ? <ChoicePick card={card} /> : <ChoiceForm card={card} />;
}


function isPick(question: FlowChoiceQuestion): boolean {
  return question.type === "single_select" && Boolean(question.options?.length);
}


function isWorkspacePick(card: CardOf<"choice">): boolean {
  return Boolean(card.data.candidateProjectIds?.length);
}

function ChoicePick({ card }: FlowCardProps<"choice">) {
  const t = useT();
  const { busy, error, run } = useCardAction(card);
  const resolved = card.state === "resolved";
  const workspace = isWorkspacePick(card);
  const resolvedPick = resolved ? pickedOption(card.resolution) : -1;
  const [pendingPick, setPendingPick] = useState<number | null>(null);
  const [listOpen, setListOpen] = useState(() => !resolved);
  const picked = pendingPick ?? resolvedPick;
  const selectedLabel = picked >= 0 ? card.data.options[picked] : undefined;
  
  
  
  const skippable = !resolved && Boolean(card.data.interactionId);
  
  const clarify = Boolean(card.data.candidateProjectIds?.length || card.data.candidateThreadIds?.length);
  const question = clarify ? undefined : card.data.questions?.[0];
  const settled = question && resolved ? settledAnswers(card.resolution)?.[question.id] : undefined;
  const written = typeof settled === "string" ? settled : undefined;
  const [own, setOwn] = useState("");
  const [typing, setTyping] = useState(false);
  const submitOwn = () => {
    const text = own.trim();
    if (question && text) void run("answer", undefined, { [question.id]: text });
  };
  const pickWorkspace = (index: number) => {
    if (resolved || Boolean(busy)) return;
    setPendingPick(index);
    setListOpen(false);
    void run("pick", index);
  };
  
  let open = listOpen;
  if (workspace && error && pendingPick !== null && !resolved && !listOpen) {
    setListOpen(true);
    open = true;
  }
  const collapsed = workspace && picked >= 0 && !open;
  if (collapsed) {
    return (
      <article className="flow-card ask workspace" data-collapsed="" data-card-id={card.cardId}>
        <button
          type="button"
          className="flow-ws-summary"
          aria-expanded="false"
          aria-label={`${card.data.question} — ${selectedLabel}`}
          onClick={() => setListOpen(true)}
        >
          <span className="q">{card.data.question}</span>
          <span className="pick">{selectedLabel}</span>
          <IconDown aria-hidden="true" />
        </button>
        {error && <p className="err" role="status">{error}</p>}
      </article>
    );
  }
  return (
    <article className={`flow-card ask${workspace ? " workspace" : ""}`} data-card-id={card.cardId}>
      <div className="hd">
        <b>{card.data.question}</b>
        {workspace && picked >= 0 && (
          <button
            type="button"
            className="flow-ws-toggle"
            aria-expanded="true"
            aria-label={t("flowCollapse")}
            onClick={() => setListOpen(false)}
          >
            <IconDown aria-hidden="true" />
          </button>
        )}
      </div>
      <div className="bd">
        <div className="flow-opts" data-r={resolved ? "" : undefined} role="group" aria-label={card.data.question}>
          {card.data.options.map((option, index) => (
            <button
              key={index}
              type="button"
              className={`opt${picked === index ? " on" : ""}`}
              aria-pressed={picked === index}
              disabled={resolved || Boolean(busy)}
              onClick={() => workspace ? pickWorkspace(index) : void run("pick", index)}
            >
              <span className="n" aria-hidden="true">{index + 1}</span>
              <span>{option}</span>
            </button>
          ))}
          {question && !resolved && (typing ? (
            <div className="flow-own">
              <Input
                aria-label={t("flowAnswerOther")}
                placeholder={t("flowAnswerOtherPlaceholder")}
                value={own}
                disabled={Boolean(busy)}
                autoFocus
                onChange={(event) => setOwn(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") submitOwn();
                }}
              />
              <Button variant="primary" size="sm" disabled={!own.trim() || Boolean(busy)} onClick={submitOwn}>
                {t("flowAnswerSubmit")}
              </Button>
            </div>
          ) : (
            <button
              type="button"
              className="opt"
              data-other="true"
              disabled={Boolean(busy)}
              onClick={() => setTyping(true)}
            >
              <span className="n" aria-hidden="true"><IconEdit /></span>
              <span>{t("flowAnswerOther")}</span>
            </button>
          ))}
          {written && (
            <div className="opt on" data-static="true" role="status" aria-label={`${card.data.question} — ${t("flowAnswerOther")}`}>
              <span className="n" aria-hidden="true"><IconEdit /></span>
              <span>{written}</span>
            </div>
          )}
        </div>
      </div>
      {skippable && (
        <div className="ft">
          <Button
            variant="ghost"
            size="sm"
            disabled={Boolean(busy)}
            title={t("flowAnswerSkipHint")}
            onClick={() => void run("skip")}
          >
            {t("flowAnswerSkip")}
          </Button>
        </div>
      )}
      {resolved && card.resolution === "skip" && <p className="why" role="status">{t("flowAnswerSkipped")}</p>}
      {error && <p className="err" role="status">{error}</p>}
    </article>
  );
}





function ChoiceForm({ card }: FlowCardProps<"choice">) {
  const t = useT();
  const { busy, error, run } = useCardAction(card);
  const resolved = card.state === "resolved";
  const questions = card.data.questions ?? [];
  const [drafted, setDrafted] = useState<FlowCardAnswers>({});
  
  const answers = (resolved ? settledAnswers(card.resolution) : undefined) ?? drafted;
  const closed = resolved || Boolean(busy);
  const missing = questions.some((question) => question.required !== false && !answered(answers, question));
  const write = (questionId: string, value: FlowCardAnswers[string] | undefined) =>
    setDrafted((current) => {
      const next = { ...current };
      const blank = value === undefined || value === "" || (Array.isArray(value) && !value.length);
      if (blank) delete next[questionId];
      else next[questionId] = value;
      return next;
    });
  return (
    <article className="flow-card ask" data-card-id={card.cardId}>
      <div className="bd">
        {questions.map((question) => (
          <div className="flow-q" key={question.id} data-q={question.id}>
            <p className="lbl">{question.label}</p>
            <AnswerField
              question={question}
              value={answers[question.id]}
              disabled={closed}
              onChange={(value) => write(question.id, value)}
            />
          </div>
        ))}
      </div>
      {!resolved && (
        <div className="ft">
          <Button
            variant="primary"
            size="sm"
            disabled={missing || closed}
            onClick={() => void run("answer", undefined, answers)}
          >
            {t("flowAnswerSubmit")}
          </Button>
          { }
          <Button
            variant="ghost"
            size="sm"
            disabled={closed}
            title={t("flowAnswerSkipHint")}
            onClick={() => void run("skip")}
          >
            {t("flowAnswerSkip")}
          </Button>
        </div>
      )}
      {resolved && card.resolution === "skip" && <p className="why" role="status">{t("flowAnswerSkipped")}</p>}
      {error && <p className="err" role="status">{error}</p>}
    </article>
  );
}


function AnswerField({
  question,
  value,
  disabled,
  onChange,
}: {
  question: FlowChoiceQuestion;
  value: FlowCardAnswers[string] | undefined;
  disabled: boolean;
  onChange: (value: FlowCardAnswers[string] | undefined) => void;
}) {
  const t = useT();
  if (question.options?.length) {
    const multiple = question.type === "multi_select";
    const picked = Array.isArray(value) ? value : typeof value === "string" ? [value] : [];
    
    const known = new Set(question.options.map((option) => option.value));
    const picks = picked.filter((item) => known.has(item));
    const own = picked.find((item) => !known.has(item)) ?? "";
    const writeOwn = (text: string) =>
      onChange(multiple ? [...picks, ...(text ? [text] : [])] : text || undefined);
    return (
      <>
        <div className="flow-opts" role="group" aria-label={question.label}>
          {question.options.map((option, index) => {
            const on = picks.includes(option.value);
            return (
              <button
                key={option.value}
                type="button"
                className={`opt${on ? " on" : ""}`}
                aria-pressed={on}
                disabled={disabled}
                onClick={() => {
                  if (!multiple) {
                    onChange(option.value);
                    return;
                  }
                  const next = on ? picks.filter((v) => v !== option.value) : [...picks, option.value];
                  onChange(own ? [...next, own] : next);
                }}
              >
                <span className="n" aria-hidden="true">{index + 1}</span>
                <span>{option.label}</span>
              </button>
            );
          })}
        </div>
        <div className="flow-own">
          <Input
            aria-label={`${question.label} — ${t("flowAnswerOther")}`}
            placeholder={t("flowAnswerOtherPlaceholder")}
            value={own}
            disabled={disabled}
            onChange={(event) => writeOwn(event.target.value)}
          />
        </div>
      </>
    );
  }
  if (question.type === "boolean") {
    const answered = typeof value === "boolean" ? value : undefined;
    return (
      <div className="flow-opts" role="group" aria-label={question.label}>
        {[true, false].map((flag) => (
          <button
            key={String(flag)}
            type="button"
            className={`opt${answered === flag ? " on" : ""}`}
            aria-pressed={answered === flag}
            disabled={disabled}
            onClick={() => onChange(flag)}
          >
            <span>{flag ? t("flowAnswerYes") : t("flowAnswerNo")}</span>
          </button>
        ))}
      </div>
    );
  }
  if (question.type === "number") {
    return (
      <Input
        type="number"
        aria-label={question.label}
        value={typeof value === "number" ? String(value) : ""}
        min={question.min}
        max={question.max}
        disabled={disabled}
        onChange={(event) => onChange(event.target.value === "" ? undefined : Number(event.target.value))}
      />
    );
  }
  if (question.type === "textarea") {
    return (
      <TextArea
        aria-label={question.label}
        rows={3}
        value={typeof value === "string" ? value : ""}
        disabled={disabled}
        onChange={(event) => onChange(event.target.value)}
      />
    );
  }
  return (
    <Input
      aria-label={question.label}
      value={typeof value === "string" ? value : ""}
      disabled={disabled}
      onChange={(event) => onChange(event.target.value)}
    />
  );
}

function answered(answers: FlowCardAnswers, question: FlowChoiceQuestion): boolean {
  const value = answers[question.id];
  if (typeof value === "boolean") return true;
  if (typeof value === "number") return Number.isFinite(value);
  if (Array.isArray(value)) return value.length > 0;
  return typeof value === "string" && value.trim().length > 0;
}


export function settledAnswers(resolution: string | undefined): FlowCardAnswers | undefined {
  if (!resolution?.startsWith("answer:")) return undefined;
  try {
    const parsed: unknown = JSON.parse(resolution.slice("answer:".length));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as FlowCardAnswers) : undefined;
  } catch {
    return undefined;
  }
}


export function pickedOption(resolution: string | undefined): number {
  const match = /^(?:pick:)?(\d+)$/.exec(resolution ?? "");
  return match ? Number(match[1]) : -1;
}

export function PlanCard({ card }: FlowCardProps<"plan">) {
  const t = useT();
  const actions = useFlowActions();
  const thread = useCardThread(card.threadId);
  const { busy, run } = useCardAction(card);
  const resolved = card.state === "resolved";
  const threadId = card.threadId;
  return (
    <article className="flow-card" data-r={resolved ? card.resolution ?? "ok" : undefined} data-card-id={card.cardId}>
      <div className="hd">
        <b>{thread?.title ?? card.data.title}</b>
        <Badge tone="accent">{t("flowPlan")}</Badge>
      </div>
      <div className="bd">
        <ol className="flow-plan">
          {card.data.items.map((item, index) => <li key={index}>{item}</li>)}
        </ol>
      </div>
      <div className="ft">
        {resolved ? (
          <FlowStamp tone="ok">{t("flowApproved")}</FlowStamp>
        ) : (
          <>
            <Button variant="primary" size="sm" disabled={Boolean(busy)} onClick={() => void run("approve")}>
              {t("flowApprovePlan")}
            </Button>
            {threadId && (
              <Button variant="secondary" size="sm" onClick={() => actions.replyTo(threadId)}>
                {t("flowRevisePlan")}
              </Button>
            )}
          </>
        )}
      </div>
    </article>
  );
}
