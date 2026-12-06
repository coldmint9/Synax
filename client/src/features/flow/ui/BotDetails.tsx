import { useMemo, useState } from "react";
import type { FlowMemberSchedule } from "../../../../../packages/contracts/flow";
import { flowApi } from "../../../adapters/transport/flow";
import { Switch } from "../../../shared/ui/ui/Toggle";
import { applyLive } from "../data/flow-reducers";
import { useLocale } from "../../../shared/hooks/useLocale";
import { Button } from "../../../shared/ui/ui/Button";
import { useFlowStore } from "../data/flow-store";
import { flowThreadActive, flowThreadCounts, flowThreadNeedsYou } from "../data/flow-thread-state";
import type { FlowMember, FlowThread } from "../data/flow-types";
import { FLOW_STATUS_LABEL, FlowAvatar, IconSliders, StatusPill } from "./flow-bits";
import { isDefaultMemberRole } from "./member-templates";
import { MemberSettings } from "./MemberSettings";
import "./bot-details.css";

const EMPTY_THREADS: Record<string, FlowThread> = {};

export function BotDetails({ channelId }: { channelId: string }) {
  const { t } = useLocale();
  const member = useFlowStore((s) => s.channels[channelId]?.members[0]);
  const [editing, setEditing] = useState(false);
  if (!member) return <p className="flow-empty">{t("flowBotUnavailable")}</p>;
  return (
    <article className="flow-bot-details" aria-label={t("flowBotDetails")}>
      <header className="flow-bot-identity">
        <BotAvatar channelId={channelId} member={member} />
        <div className="flow-bot-facts"><h3>{member.name}</h3><span className="flow-bot-model" title={t("flowMemberModel")}>
          <span>{t("flowMemberModel")}</span> <code>{member.model || t("flowMemberModelDefault")}</code>
          {member.reasoningEffort && <small> · {member.reasoningEffort}</small>}
        </span></div>
        <Button variant="ghost" size="xs" iconOnly aria-label={`${t("flowMemberSettings")} · ${member.name}`} title={t("flowMemberSettings")} onClick={() => setEditing(true)}><IconSliders /></Button>
      </header>
      <Responsibilities member={member} />
      <WorkPool channelId={channelId} agentId={member.agentId} />
      <Schedules channelId={channelId} agentId={member.agentId} />
      {editing && <MemberSettings channelId={channelId} open initialAgentId={member.agentId} onClose={() => setEditing(false)} />}
    </article>
  );
}

function BotAvatar({ channelId, member }: { channelId: string; member: FlowMember }) {
  const busy = useFlowStore((s) => s.channels[channelId]?.memberWork[member.agentId]?.status === "working"
    || (s.busyBotIds?.has(member.agentId) ?? (s.summaries[channelId]?.runningThreads ?? 0) > 0));
  return <FlowAvatar member={member} size="lg" busy={busy} />;
}

function Responsibilities({ member }: { member: FlowMember }) {
  const { t } = useLocale();
  const description = isDefaultMemberRole(member.role) ? undefined : member.role;
  const capabilities = member.capabilities;
  return <section>
    <h4>{t("flowBotResponsibilities")}</h4>
    {description && <p>{description}</p>}
    {capabilities?.length ? <ul className="flow-bot-skills">{capabilities.map((cap) => <li key={cap.id}>{cap.description}</li>)}</ul> : null}
    {member.instructions?.trim() && <p className="flow-bot-instructions">{member.instructions}</p>}
    {!description && !capabilities?.length && !member.instructions?.trim() && <p className="flow-bot-empty">{t("flowBotNoResponsibilities")}</p>}
  </section>;
}

function WorkPool({ channelId, agentId }: { channelId: string; agentId: string }) {
  const { t } = useLocale();
  const threads = useFlowStore((s) => s.channels[channelId]?.threads ?? EMPTY_THREADS);
  const work = useFlowStore((s) => s.channels[channelId]?.memberWork[agentId]);
  const setDrawer = useFlowStore((s) => s.setDrawer);
  const { recent, counts } = useMemo(() => {
    const owned = Object.values(threads).filter((th) => th.ownerAgentId === agentId);
    const counts = flowThreadCounts(owned);
    owned.sort((a, b) => Number(flowThreadNeedsYou(b)) - Number(flowThreadNeedsYou(a)) || Number(flowThreadActive(b)) - Number(flowThreadActive(a)) || b.updatedAt.localeCompare(a.updatedAt));
    return { recent: owned.slice(0, 3), counts };
  }, [threads, agentId]);
  return <section>
    <div className="flow-bot-heading"><h4>{t("flowBotWorkPool")}</h4>
      {recent.length > 0 && <Button variant="tertiary" size="xs" onClick={() => setDrawer({ tab: "threads", threadId: null })}>{t("flowBotAllItems")}</Button>}
    </div>
    <dl className="flow-bot-counts">
      <div><dt>{t("flowThreadsInProgress")}</dt><dd>{counts.running}</dd></div>
      <div><dt>{t("flowThreadsNeedYou")}</dt><dd>{counts.needsYou}</dd></div>
      <div><dt>{t("flowBotRecentlyEnded")}</dt><dd>{counts.ended}</dd></div>
    </dl>
    {work && <p className="flow-bot-activity" role="status">{work.activity || t(work.status === "waiting" ? "flowStatusWaiting" : "flowStatusRunning")}</p>}
    {recent.length ? <ul className="flow-bot-items">{recent.map((th) => <li key={th.id}><button type="button" onClick={() => setDrawer({ tab: "threads", threadId: th.id })}>
      <span>{th.title}</span><StatusPill status={th.status}>{t(FLOW_STATUS_LABEL[th.status])}</StatusPill>
    </button></li>)}</ul> : <p className="flow-bot-empty">{t("flowNoThreads")}</p>}
  </section>;
}

function Schedules({ channelId, agentId }: { channelId: string; agentId: string }) {
  const { locale, t } = useLocale();
  const sources = useFlowStore((s) => s.channels[channelId]?.memberSchedules);
  const threads = useFlowStore((s) => s.channels[channelId]?.threads ?? EMPTY_THREADS);
  const tasks = useMemo(() => Object.values(sources ?? {}).filter((source) => source.agentId === agentId)
    .flatMap((source) => source.tasks.map((task) => ({ ...task, source: source.sourceChannelId })))
    .sort((a, b) => a.until.localeCompare(b.until)), [sources, agentId]);
  const time = useMemo(() => new Intl.DateTimeFormat(locale, { dateStyle: "short", timeStyle: "short" }), [locale]);
  return <section>
    <h4>{t("flowBotSchedules")}</h4>
    {tasks.length ? <ul className="flow-bot-timers">{tasks.map((task) =>
      <ScheduleRow key={JSON.stringify([task.source, task.key])} channelId={channelId} task={task}
        threadNames={task.threadIds.map((id) => threads[id]?.title ?? id).join(" · ")} time={time} />
    )}</ul> : <p className="flow-bot-empty">{t("flowBotNoSchedules")}</p>}
  </section>;
}

function ScheduleRow({ channelId, task, threadNames, time }: {
  channelId: string; task: FlowMemberSchedule & { source: string }; threadNames: string; time: Intl.DateTimeFormat;
}) {
  const { t } = useLocale();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const enabled = task.enabled !== false;
  const title = task.instruction || task.predicate || t("flowBotReminder");
  async function toggle(value: boolean) {
    setSaving(true);
    setError("");
    try {
      const change = await flowApi.setScheduleEnabled(channelId, task.source, task.key, value);
      useFlowStore.getState().updateChannel(channelId, (state) => applyLive(state, [change]));
    } catch (err) {
      setError(err instanceof Error ? err.message : t("flowBotScheduleSaveFailed"));
    } finally {
      setSaving(false);
    }
  }
  const cadence = task.repeat ? t(task.repeat === "daily" ? "flowBotScheduleDaily" : "flowBotScheduleWeekly")
    : task.intervalSec ? t("flowBotInterval", { n: task.intervalSec }) : "";
  return <li>
    <div className="flow-bot-schedule-heading"><b>{title}</b>
      <Switch size="sm" aria-label={`${title}${threadNames ? ` · ${threadNames}` : ""}`} checked={enabled} disabled={saving} onChange={toggle} />
    </div>
    {threadNames && <span>{threadNames}</span>}
    <span>{enabled ? <>{t("flowBotNextRun")} <time dateTime={task.until}>{time.format(new Date(task.until))}</time></>
      : t("flowBotSchedulePaused")}{cadence && ` · ${cadence}`}</span>
    {error && <span role="alert">{error}</span>}
  </li>;
}
