import { motion } from "motion/react";
import { useCallback, useMemo, useRef, useState, useSyncExternalStore } from "react";
import {
  flowChannelSettings,
  flowMemberPermissionTier,
  FLOW_GUARDRAILS,
  FLOW_SETTINGS_LIMITS,
  isCollaborationFlowChannelKind,
  type FlowChannelSettings,
  type FlowGuardrail,
  type FlowPatchChannelRequest,
} from "../../../../../packages/contracts/flow";
import { useLiveBackgroundTasks } from "../../agent-workspace/state/sessionBackgroundTaskIndex";
import { flowApi } from "../../../adapters/transport/flow";
import { useLocale } from "../../../shared/hooks/useLocale";
import { useShellStore } from "../../../shared/state/shellStore";
import { Button } from "../../../shared/ui/ui/Button";
import { Badge } from "../../../shared/ui/ui/Display";
import { Progress } from "../../../shared/ui/ui/Progress";
import { Description, Field, Input, Label, TextArea } from "../../../shared/ui/ui/Field";
import { Switch as UiSwitch } from "../../../shared/ui/ui/Toggle";
import { saveFlowMember } from "../data/flow-directory";
import { useFlowStore, type FlowDrawerTab } from "../data/flow-store";
import type {
  FlowMember,
  FlowMemberWork,
  FlowThread,
  FlowThreadControl,
  FlowThreadDetail,
} from "../data/flow-types";
import {
  flowDisplayState,
  flowMemberLoads,
  flowThreadActive,
  flowThreadAutoWakeable,
  flowThreadBucket,
  flowThreadCounts,
  flowThreadMode,
  flowThreadNeedsYou,
  type FlowThreadMode,
} from "../data/flow-thread-state";
import {
  FLOW_POINT_LABEL,
  threadStatusLabel,
  FlowAvatar,
  FlowThreadAutoWakeLamp,
  IconBack,
  IconInbox,
  IconList,
  IconPlus,
  IconShield,
  IconSliders,
  IconUsers,
  IconX,
  PointIcon,
  StatusPill,
  clockOf,
  hueStyle,
} from "./flow-bits";
import { useFlowMotion } from "./flow-motion";
import { BotDetails } from "./BotDetails";
import { AddMemberDialog } from "./AddMemberDialog";
import { MemberSettings } from "./MemberSettings";
import { HandoffLine } from "./cards/MemberCards";
import { ResultCard } from "./cards/OutcomeCards";

const EMPTY_THREADS: Record<string, FlowThread> = {};
const EMPTY_MEMBERS: FlowMember[] = [];
const EMPTY_WORK: Record<string, FlowMemberWork> = {};

const THREAD_MODE_LABEL: Record<FlowThreadMode, "flowThreadModeChat" | "flowThreadModeGoal" | "flowThreadModeSuper"> = {
  chat: "flowThreadModeChat",
  goal: "flowThreadModeGoal",
  super: "flowThreadModeSuper",
};

const noSnapshot = () => null;

export interface ThreadDrawerProps {
  channelId: string;
  loadThread: (threadId: string, resultRunId?: string) => Promise<FlowThreadDetail>;
  control: (threadId: string, control: FlowThreadControl) => Promise<void>;
  patchChannel: (patch: FlowPatchChannelRequest) => Promise<void>;
  



  dissolveChannel: (options?: { force?: boolean }) => Promise<void>;
  
  openSession: (sessionId: string, projectId: string) => void;
  replyTo: (threadId: string) => void;
  close: () => void;
  onThread?: (threadId: string) => void;
}


export function ThreadDrawer(props: ThreadDrawerProps) {
  const threadId = useFlowStore((s) => s.drawer.threadId);
  const resultRunId = useFlowStore((s) => s.drawer.resultRunId ?? undefined);
  return (
    <div className="flow-d-in">
      <Tabs {...props} />
      <div className="flow-d-scroll" key={resultRunId ? `${threadId}/${resultRunId}` : threadId ?? "overview"}>
        {threadId ? <ThreadDetail {...props} threadId={threadId} resultRunId={resultRunId} /> : <TabBody {...props} />}
      </div>
    </div>
  );
}

function useLiveOf(channelId: string, threadId: string) {
  return useFlowStore((s) => {
    const channel = s.channels[channelId];
    if (!channel) return undefined;
    for (const card of Object.values(channel.cards)) {
      if (card.kind === "progress" && card.threadId === threadId) return channel.liveCards[card.cardId];
    }
    return undefined;
  });
}

function StatusText({ thread, percent }: { thread: FlowThread; percent?: number }) {
  const { t } = useLocale();
  return (
    <StatusPill status={thread.status}>
      {thread.status === "running" && percent !== undefined ? `${Math.round(percent)}%` : t(threadStatusLabel(thread.status, thread.reason))}
    </StatusPill>
  );
}

type TabItem = { id: FlowDrawerTab; label: string; icon: React.ReactNode; count?: number; warn?: boolean };


function useCurrentTab(channelId: string): FlowDrawerTab {
  const group = useFlowStore((s) => isCollaborationFlowChannelKind(s.channels[channelId]?.channel?.kind ?? ""));
  const tab = useFlowStore((s) => s.drawer.tab);
  return group || tab === "inbox" || tab === "members" ? tab : "threads";
}

function Tabs({ channelId, close }: ThreadDrawerProps) {
  const { t } = useLocale();
  const { selection } = useFlowMotion();
  const group = useFlowStore((s) => isCollaborationFlowChannelKind(s.channels[channelId]?.channel?.kind ?? ""));
  const detail = useFlowStore((s) => Boolean(s.drawer.threadId));
  const setDrawer = useFlowStore((s) => s.setDrawer);
  const members = useFlowStore((s) => s.channels[channelId]?.members ?? EMPTY_MEMBERS);
  const threads = useFlowStore((s) => s.channels[channelId]?.threads ?? EMPTY_THREADS);
  const current = useCurrentTab(channelId);
  const { active, waiting } = useMemo(() => {
    const counts = flowThreadCounts(Object.values(threads));
    return { active: counts.active, waiting: counts.needsYou > 0 };
  }, [threads]);
  const tabs: TabItem[] = group
    ? [
        { id: "members", label: t("flowMembers"), icon: <IconUsers />, count: members.length },
        { id: "threads", label: t("flowThreads"), icon: <IconList />, count: active, warn: waiting },
        { id: "audit", label: t("flowAuditTab"), icon: <IconShield /> },
        { id: "settings", label: t("flowTabSettings"), icon: <IconSliders /> },
      ]
    : [
        { id: "members", label: t("flowBotDetails"), icon: <IconUsers /> },
        { id: "threads", label: t("flowThreads"), icon: <IconList />, count: active, warn: waiting },
      ];
  if (current === "inbox") tabs.push({ id: "inbox", label: t("flowAttention"), icon: <IconInbox /> });
  
  const on = detail ? "threads" : current;
  return (
    
    <div className="flow-phead">
      <div className="flow-ptabs" role="tablist" aria-label={t(group ? "flowMembersAndThreads" : "flowBotDetailsAndItems")}>
        {tabs.map((item) => (
          <button
            key={item.id}
            type="button"
            role="tab"
            aria-selected={on === item.id}
            onClick={() => setDrawer({ tab: item.id, threadId: null })}
          >
            {on === item.id && (
              <motion.span aria-hidden="true" layoutId="flow-drawer-tab" className="flow-ptabs-ink" transition={selection} />
            )}
            <span className="flow-ptabs-in">
              {item.icon}
              {item.label}
              {item.count !== undefined && <span className="c" data-tone={item.warn ? "warn" : undefined}>{item.count}</span>}
            </span>
          </button>
        ))}
      </div>
      <Button variant="ghost" size="xs" iconOnly className="flow-pclose" aria-label={t("flowClose")} onClick={close}><IconX /></Button>
    </div>
  );
}

function TabBody(props: ThreadDrawerProps) {
  const current = useCurrentTab(props.channelId);
  const direct = useFlowStore((s) => s.channels[props.channelId]?.channel?.kind === "direct");
  return (
    <>
      {current === "members" && (direct ? <BotDetails key={props.channelId} channelId={props.channelId} /> : <MembersTab {...props} />)}
      {current === "threads" && <ThreadsTab channelId={props.channelId} />}
      {current === "audit" && <AuditTab channelId={props.channelId} />}
      {current === "settings" && <SettingsTab {...props} />}
      {current === "inbox" && <InboxTab {...props} />}
    </>
  );
}

function MembersTab({ channelId, patchChannel }: ThreadDrawerProps) {
  const { t } = useLocale();
  const channel = useFlowStore((s) => s.channels[channelId]?.channel);
  const members = useFlowStore((s) => s.channels[channelId]?.members ?? EMPTY_MEMBERS);
  const threads = useFlowStore((s) => s.channels[channelId]?.threads ?? EMPTY_THREADS);
  const work = useFlowStore((s) => s.channels[channelId]?.memberWork ?? EMPTY_WORK);
  const [shake, setShake] = useState(0);
  const [editing, setEditing] = useState<string | null | undefined>(undefined);
  const [adding, setAdding] = useState(false);
  const group = Boolean(channel && isCollaborationFlowChannelKind(channel.kind));
  
  const loads = useMemo(() => flowMemberLoads(Object.values(threads)), [threads]);
  const settings = flowChannelSettings(channel);
  const cap = channel?.memberCap ?? members.length;

  const changeCap = async (next: number) => {
    if (next < Math.max(1, members.length) || next > 64) return setShake((n) => n + 1);
    try {
      await patchChannel({ memberCap: next });
    } catch {
      setShake((n) => n + 1);
    }
  };

  return (
    <>
      {group && (
      <>
      <div className="flow-capbar">
        <span className="m">
          <b>{t("flowCapTitle")} · {members.length}/{cap}</b>
          <span className="seats" aria-hidden="true">
            {Array.from({ length: Math.min(cap, 16) }, (_, i) => <i key={i} data-on={i < members.length ? "" : undefined} />)}
          </span>
        </span>
        <span key={shake} className={`flow-stepper${shake ? " shake" : ""}`}>
          <button type="button" aria-label={t("flowCapLess")} onClick={() => void changeCap(cap - 1)}>−</button>
          <output aria-label={t("flowCapLabel")}>{cap}</output>
          <button type="button" aria-label={t("flowCapMore")} onClick={() => void changeCap(cap + 1)}>+</button>
        </span>
      </div>
      <div className="flow-switch-row bare">
        <div className="x"><b>{t("flowElastic")}</b><span>{t("flowElasticHint")}</span></div>
        <Switch on={settings.elastic} label={t("flowElastic")} onChange={(on) => void patchChannel({ settings: { ...(channel?.settings ?? {}), elastic: on } })} />
      </div>
      </>
      )}
      <section className="flow-psec">
      {group && (
        <h4 className="flow-d-h">
          <span>{t("flowMembers")}</span>
          <Button variant="tertiary" size="xs" onClick={() => setAdding(true)}><IconPlus />{t("flowMemberAdd")}</Button>
        </h4>
      )}
      {members.map((member) => {
        const load = loads[member.agentId] ?? { active: 0, needsYou: 0, running: 0 };
        const now = load.focus;
        
        const busyWork = work[member.agentId];
        const tier = flowMemberPermissionTier(member);
        return (
          <button
            key={member.agentId}
            type="button"
            className="flow-mem"
            style={hueStyle(member.hue)}
            

            data-load={busyWork || load.active > 0 ? "busy" : "idle"}
            aria-label={`${t("flowMemberSettings")} · ${member.name}`}
            onClick={() => setEditing(member.agentId)}
          >
            
            <FlowAvatar member={member} busy={busyWork?.status === "working" || load.running > 0} />
            <span className="m">
              <span className="n">
                <b>{member.name}</b>
                <small>{member.role}</small>
                <Badge size="sm" tone={tier === "auto" ? "warning" : "success"}>
                  {tier === "auto" ? t("flowPermissionAuto") : t("flowPermissionFree")}
                </Badge>
              </span>
              <span className="s">
                <span className="model">{member.model ? member.model.split("/").pop() : t("flowMemberModelDefault")}{member.reasoningEffort ? ` · ${member.reasoningEffort}` : ""}</span>
                <span className="now" data-wait={busyWork?.status === "waiting" || (now && flowThreadNeedsYou(now)) ? "" : undefined}>
                  {busyWork
                    ? busyWork.status === "waiting"
                      ? `${t("flowStatusWaiting")}${busyWork.activity ? ` · ${busyWork.activity}` : ""}`
                      : busyWork.activity ?? t("flowStatusRunning")
                    : now ? `${now.title} · ${t(threadStatusLabel(now.status, now.reason))}` : t("flowMemberIdleHint")}
                </span>
                <span className="flow-loadbars" aria-label={t("flowThreadsActive", { n: load.active })}>
                  {[0, 1, 2, 3].map((i) => <i key={i} data-on={i < load.active ? "" : undefined} />)}
                </span>
              </span>
            </span>
          </button>
        );
      })}
      </section>
      <MemberSettings
        channelId={channelId}
        open={editing !== undefined}
        initialAgentId={editing ?? null}
        onSelect={group ? (agentId) => setEditing(agentId ?? null) : undefined}
        onClose={() => setEditing(undefined)}
      />
      {group && (
        <AddMemberDialog
          open={adding}
          channelId={channelId}
          onClose={() => setAdding(false)}
          onHire={() => {
            setAdding(false);
            setEditing(null);
          }}
        />
      )}
    </>
  );
}

function ThreadsTab({ channelId }: { channelId: string }) {
  const { t } = useLocale();
  const threads = useFlowStore((s) => s.channels[channelId]?.threads ?? EMPTY_THREADS);
  const groups = useMemo(() => {
    const list = Object.values(threads).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    return [
      { key: "need", label: t("flowThreadsNeedYou"), items: list.filter((th) => flowThreadBucket(th) === "need") },
      { key: "run", label: t("flowThreadsInProgress"), items: list.filter((th) => flowThreadBucket(th) === "run") },
      { key: "done", label: t("flowThreadsFinished"), items: list.filter((th) => flowThreadBucket(th) === "done") },
    ].filter((g) => g.items.length > 0);
  }, [threads, t]);
  if (!groups.length) return <p className="flow-empty">{t("flowNoThreads")}</p>;
  return (
    <>
      {groups.map((group) => (
        <section key={group.key} className="flow-psec flow-d-group" data-group={group.key}>
          <h4 className="flow-d-h"><span>{group.label} · {group.items.length}</span></h4>
          <div className="flow-tl">
            {group.items.map((thread) => <ThreadRow key={thread.id} channelId={channelId} thread={thread} />)}
          </div>
        </section>
      ))}
    </>
  );
}






type AuditFilter = "all" | "work" | "high" | "snap";
const KIND_RANK: Record<AuditFilter, (text: string) => boolean> = {
  all: () => true,
  work: (text) => /edit|write|add |patch|多行|写入|命令|\$|›/.test(text),
  high: (text) => /push|reset|--force|删除|delete|rm -/.test(text),
  snap: (text) => /快照|snapshot|rollback|回滚/.test(text),
};

function AuditTab({ channelId }: { channelId: string }) {
  const { t } = useLocale();
  const [filter, setFilter] = useState<AuditFilter>("all");
  const loadThread = useFlowStore((s) => s.setDrawer);
  const threads = useFlowStore((s) => s.channels[channelId]?.threads ?? EMPTY_THREADS);
  const people = useFlowStore((s) => s.channels[channelId]?.people);
  const [rows, setRows] = useState<Array<{ thread: FlowThread; at: string; text: string }>>([]);
  const [loading, setLoading] = useState(true);

  const order = useMemo(
    () => Object.values(threads).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, 12),
    [threads],
  );
  const key = order.map((th) => `${th.id}:${th.revision}`).join("|");
  
  
  
  const subscribeAudit = useCallback(() => {
    let alive = true;
    setLoading(true);
    Promise.all(order.map((th) => flowApi.thread(th.id).then((detail) => ({ th, detail }), () => null)))
      .then((pages) => {
        if (!alive) return;
        const flat = pages.flatMap((page) => page ? page.detail.activity.map((entry) => ({ thread: page.th, at: entry.at, text: entry.text })) : []);
        flat.sort((a, b) => b.at.localeCompare(a.at));
        setRows(flat);
      })
      .finally(() => alive && setLoading(false));
    return () => {
      alive = false;
    };
  }, [key]);
  useSyncExternalStore(subscribeAudit, noSnapshot, noSnapshot);

  const shown = rows.filter((row) => KIND_RANK[filter](row.text));
  const counts = flowThreadCounts(Object.values(threads));
  return (
    <>
      <p className="flow-d-note">{t("flowAuditNote")}</p>
      <div className="flow-stats">
        <span><b>{rows.length}</b>{t("flowAuditEntries")}</span>
        <span><b>{counts.needsYou}</b>{t("flowThreadsNeedYou")}</span>
        <span><b>{counts.active}</b>{t("flowThreadsOnPlate")}</span>
      </div>
      <div className="flow-filters">
        {([["all", t("flowAuditAll")], ["work", t("flowAuditWork")], ["high", t("flowAuditHigh")], ["snap", t("flowAuditSnap")]] as Array<[AuditFilter, string]>).map(([id, label]) => (
          <Button key={id} variant={filter === id ? "primary" : "tertiary"} size="xs" aria-pressed={filter === id} onClick={() => setFilter(id)}>
            {label}
          </Button>
        ))}
      </div>
      <div className="flow-tl">
        {shown.map((row, index) => (
          <button
            key={`${row.thread.id}-${row.at}-${index}`}
            type="button"
            className="flow-lg-row"
            data-kind={KIND_RANK.high(row.text) ? "high" : KIND_RANK.snap(row.text) ? "snap" : "work"}
            onClick={() => loadThread({ open: true, threadId: row.thread.id })}
          >
            <FlowAvatar member={people?.[row.thread.ownerAgentId]} size="xs" />
            <span className="x" title={row.text}>{row.text}</span>
            <time dateTime={row.at}>{clockOf(row.at)}</time>
          </button>
        ))}
        {!shown.length && <p className="flow-empty">{loading ? t("commonLoading") : t("flowAuditEmpty")}</p>}
      </div>
    </>
  );
}

function InboxTab({ channelId, onThread }: ThreadDrawerProps) {
  const { t } = useLocale();
  const threads = useFlowStore((s) => s.channels[channelId]?.threads ?? EMPTY_THREADS);
  const people = useFlowStore((s) => s.channels[channelId]?.people);
  const list = Object.values(threads).filter(flowThreadNeedsYou);
  if (!list.length) return <p className="flow-empty">{t("flowInboxEmpty")}</p>;
  return (
    <>
      <p className="flow-d-note">{t("flowInboxNote")}</p>
      {list.map((thread) => (
        <button key={thread.id} type="button" className="flow-trow" onClick={() => onThread?.(thread.id)}>
          <FlowAvatar member={people?.[thread.ownerAgentId]} size="sm" />
          <span className="x">
            <b>{thread.title}</b>
            <small>{thread.id} · {people?.[thread.ownerAgentId]?.name ?? thread.ownerAgentId} · {thread.reason ?? t(threadStatusLabel(thread.status, thread.reason))}</small>
          </span>
          <StatusPill status={thread.status}>{t(threadStatusLabel(thread.status, thread.reason))}</StatusPill>
        </button>
      ))}
    </>
  );
}

function SettingsTab({ channelId, patchChannel, dissolveChannel }: ThreadDrawerProps) {
  const { t } = useLocale();
  const channel = useFlowStore((s) => s.channels[channelId]?.channel);
  const members = useFlowStore((s) => s.channels[channelId]?.members ?? EMPTY_MEMBERS);
  const threads = useFlowStore((s) => s.channels[channelId]?.threads ?? EMPTY_THREADS);
  const [name, setName] = useState(channel?.name ?? "");
  const [charter, setCharter] = useState(channel?.charter ?? "");
  const [state, setState] = useState<"idle" | "saving" | "saved" | "failed">("idle");
  const [tightening, setTightening] = useState(false);
  const [confirmingDissolve, setConfirmingDissolve] = useState(false);
  const [dissolving, setDissolving] = useState(false);
  const [dissolveError, setDissolveError] = useState<string | null>(null);
  
  
  const draftsFrom = useRef({ name: channel?.name, charter: channel?.charter });
  if (draftsFrom.current.name !== channel?.name) {
    draftsFrom.current.name = channel?.name;
    setName(channel?.name ?? "");
  }
  if (draftsFrom.current.charter !== channel?.charter) {
    draftsFrom.current.charter = channel?.charter;
    setCharter(channel?.charter ?? "");
  }
  
  const activeThreads = flowThreadCounts(Object.values(threads)).active;
  const dirty = name.trim() !== (channel?.name ?? "") || charter.trim() !== (channel?.charter ?? "");
  const reviewed = members.filter((m) => flowMemberPermissionTier(m) === "auto");
  const settings = flowChannelSettings(channel);

  const save = async () => {
    if (!name.trim() || !dirty) return;
    setState("saving");
    try {
      await patchChannel({
        ...(name.trim() !== channel?.name ? { name: name.trim() } : {}),
        ...(charter.trim() !== (channel?.charter ?? "") ? { charter: charter.trim() } : {}),
      });
      setState("saved");
    } catch {
      setState("failed");
    }
  };

  
  const patchSettings = (patch: Partial<FlowChannelSettings>) => {
    const next: FlowChannelSettings = { ...(channel?.settings ?? {}), ...patch };
    void patchChannel({ settings: next }).catch(() => setState("failed"));
  };

  const dissolve = async (force: boolean) => {
    setDissolving(true);
    setDissolveError(null);
    try {
      await dissolveChannel({ force });
    } catch (error) {
      setDissolving(false);
      setDissolveError(error instanceof Error && error.message ? error.message : t("flowGroupDissolveFailed"));
    }
  };

  const freeAll = async () => {
    setTightening(true);
    try {
      for (const member of reviewed) {
        await saveFlowMember(member.agentId, { permissionTier: "unrestricted" });
      }
    } finally {
      setTightening(false);
    }
  };

  return (
    <div className="flow-d-form">
      <Field className="flow-d-field">
        <Label>{t("flowGroupName")}</Label>
        <Input value={name} maxLength={80} onChange={(e) => { setName(e.target.value); setState("idle"); }} />
      </Field>
      <Field className="flow-d-field">
        <Label>{t("flowCharter")}</Label>
        <TextArea rows={4} maxLength={2000} value={charter} placeholder={t("flowCharterPlaceholder")} onChange={(e) => { setCharter(e.target.value); setState("idle"); }} />
        <Description>{t("flowCharterHint")}</Description>
      </Field>
      <div className="flow-d-save">
        {state === "saved" && !dirty && <span className="ok">{t("flowGroupSaved")}</span>}
        {state === "failed" && <span className="bad" role="alert">{t("flowGroupSaveFailed")}</span>}
        <Button variant="primary" size="sm" disabled={!dirty || !name.trim() || state === "saving"} onClick={() => void save()}>
          {t("flowGroupSave")}
        </Button>
      </div>

      <h4 className="flow-d-h"><span>{t("flowGuardrails")}</span></h4>
      <p className="flow-d-note">{t("flowGuardrailsHint")}</p>
      {FLOW_GUARDRAILS.map((id) => (
        <div key={id} className="flow-switch-row">
          <div className="x"><b>{t(GUARDRAIL_COPY[id][0])}</b><span>{t(GUARDRAIL_COPY[id][1])}</span></div>
          <Switch
            on={Boolean(settings.guardrails[id])}
            label={t(GUARDRAIL_COPY[id][0])}
            onChange={(on) => patchSettings({ guardrails: { ...(channel?.settings?.guardrails ?? {}), [id]: on } })}
          />
        </div>
      ))}

      <h4 className="flow-d-h"><span>{t("flowSafetyNet")}</span></h4>
      {SAFETY_CONTROLS.map(([field, label, hint]) => (
        <div key={field} className="flow-switch-row">
          <div className="x"><b>{t(label)}</b><span>{t(hint)}</span></div>
          <Switch on={settings[field]} label={t(label)} onChange={(on) => patchSettings({ [field]: on })} />
        </div>
      ))}

      <h4 className="flow-d-h"><span>{t("flowCollab")}</span></h4>
      {COLLABORATION_LIMITS.map(([field, label, hint]) => (
        <Stepper key={field} label={t(label)} hint={t(hint)} value={settings[field]}
          range={FLOW_SETTINGS_LIMITS[field]} onChange={(value) => patchSettings({ [field]: value })} />
      ))}

      <h4 className="flow-d-h"><span>{t("flowPermission")}</span></h4>
      <p className="flow-d-note">{t("flowPermissionNote")}</p>
      {reviewed.length > 0 && (
        <Button variant="tertiary" size="sm" disabled={tightening} onClick={() => void freeAll()}>
          {t("flowPermissionAllFree", { n: reviewed.length })}
        </Button>
      )}

      <h4 className="flow-d-h"><span>{t("flowDangerZone")}</span></h4>
      <div className="flow-danger">
        <span className="x">
          <b>{t("flowGroupDissolve")}</b>
          <small>
            {activeThreads > 0
              ? t("flowGroupDissolveInFlight", { n: activeThreads })
              : t("flowGroupDissolveConsequence")}
          </small>
        </span>
        {confirmingDissolve ? (
          <>
            <Button variant="ghost" size="sm" onClick={() => setConfirmingDissolve(false)}>{t("flowCancel")}</Button>
            <Button variant="danger" size="sm" pending={dissolving} onClick={() => void dissolve(activeThreads > 0)}>
              {activeThreads > 0
                ? t("flowGroupDissolveForceConfirm", { n: activeThreads })
                : t("flowGroupDissolveConfirm")}
            </Button>
          </>
        ) : (
          <Button variant="danger" size="sm" onClick={() => setConfirmingDissolve(true)}>
            {t("flowGroupDissolve")}
          </Button>
        )}
      </div>
      {dissolveError && <p className="flow-d-note bad" role="alert">{dissolveError}</p>}
    </div>
  );
}

function Switch({ on, label, onChange }: { on: boolean; label: string; onChange: (on: boolean) => void }) {
  return <UiSwitch checked={on} aria-label={label} onChange={onChange} size="sm" className="flow-switch" />;
}

function Stepper({
  label,
  hint,
  value,
  range,
  onChange,
}: {
  label: string;
  hint: string;
  value: number;
  range: readonly [number, number];
  onChange: (value: number) => void;
}) {
  return (
    <div className="flow-switch-row">
      <div className="x"><b>{label}</b><span>{hint}</span></div>
      <span className="flow-stepper">
        <button type="button" aria-label="−" disabled={value <= range[0]} onClick={() => onChange(value - 1)}>−</button>
        <output>{value}</output>
        <button type="button" aria-label="+" disabled={value >= range[1]} onClick={() => onChange(value + 1)}>+</button>
      </span>
    </div>
  );
}

const SAFETY_CONTROLS = [
  ["snapshot", "flowSnapshotLabel", "flowSnapshotHint"],
  ["worktree", "flowWorktreeLabel", "flowWorktreeHint"],
] as const;

const COLLABORATION_LIMITS = [
  ["concurrency", "flowConcurrency", "flowConcurrencyHint"],
  ["hop", "flowHop", "flowHopHint"],
  ["budget", "flowBudget", "flowBudgetHint"],
] as const;

const GUARDRAIL_COPY = {
  scope: ["flowGuardScope", "flowGuardScopeHint"],
  push: ["flowGuardPush", "flowGuardPushHint"],
  history: ["flowGuardHistory", "flowGuardHistoryHint"],
  secret: ["flowGuardSecret", "flowGuardSecretHint"],
  mass: ["flowGuardMass", "flowGuardMassHint"],
  network: ["flowGuardNetwork", "flowGuardNetworkHint"],
} as const satisfies Record<FlowGuardrail, readonly [string, string]>;

function ThreadRow({ channelId, thread }: { channelId: string; thread: FlowThread }) {
  const setDrawer = useFlowStore((s) => s.setDrawer);
  const owner = useFlowStore((s) => s.channels[channelId]?.people[thread.ownerAgentId]);
  const live = useLiveOf(channelId, thread.id);
  const state = flowDisplayState(thread.status);
  const autoWake = flowThreadAutoWakeable(thread.status, useLiveBackgroundTasks(thread.rootSessionId));
  return (
    <button type="button" className="flow-trow" style={hueStyle(owner?.hue)} data-state={state} onClick={() => setDrawer({ threadId: thread.id })}>
      <FlowAvatar member={owner} size="sm" />
      <span className="x">
        <b>{thread.title}</b>
        <small>{owner?.name ?? thread.ownerAgentId}</small>
      </span>
      <FlowThreadAutoWakeLamp active={autoWake} />
      <StatusText thread={thread} percent={live?.percent} />
    </button>
  );
}

function ThreadDetail({
  channelId,
  threadId,
  resultRunId,
  loadThread,
  control,
  openSession,
  replyTo,
}: ThreadDrawerProps & { threadId: string; resultRunId?: string }) {
  const { t } = useLocale();
  const setDrawer = useFlowStore((s) => s.setDrawer);
  const [detail, setDetail] = useState<FlowThreadDetail>();
  const storedThread = useFlowStore((s) => s.channels[channelId]?.threads[threadId]);
  const thread = storedThread ?? detail?.thread;
  const owner = useFlowStore((s) => (thread ? s.channels[channelId]?.people[thread.ownerAgentId] : undefined));
  const projects = useShellStore((s) => s.projects);
  const workspaceName = projects.find((project) => project.id === thread?.projectId)?.name ?? thread?.projectId;
  const live = useLiveOf(channelId, threadId);
  const activity = detail?.activity ?? [];
  const result = detail?.resultCard;
  const liveResult = useFlowStore((s) => result && s.channels[channelId]?.cards[result.cardId]);
  const resultCard = liveResult?.kind === "result" && liveResult.revision >= (result?.revision ?? 0) ? liveResult : result;
  const [confirmStop, setConfirmStop] = useState(false);
  const [busy, setBusy] = useState(false);

  
  
  
  const revision = storedThread?.revision;
  const pointsSeen = live?.counts?.all ?? 0;
  const lastPoint = live?.points?.[live.points.length - 1];
  const pointKey = `${pointsSeen}:${lastPoint?.id ?? ""}:${lastPoint?.state ?? ""}`;
  const subscribeActivity = useCallback(() => {
    let alive = true;
    (resultRunId ? loadThread(threadId, resultRunId) : loadThread(threadId)).then(
      (next) => alive && setDetail(next),
      () => undefined,
    );
    return () => {
      alive = false;
    };
  }, [loadThread, threadId, resultRunId, revision, pointKey]);
  useSyncExternalStore(subscribeActivity, noSnapshot, noSnapshot);

  
  const [confirmFor, setConfirmFor] = useState(threadId);
  if (confirmFor !== threadId) {
    setConfirmFor(threadId);
    if (confirmStop) setConfirmStop(false);
  }

  const back = (
    <button type="button" className="flow-back" onClick={() => setDrawer({ threadId: null })}>
      <IconBack />{t("flowAllThreads")}
    </button>
  );
  if (!thread) return back;

  const run = async (kind: FlowThreadControl) => {
    setBusy(true);
    try {
      await control(threadId, kind);
      setConfirmStop(false);
    } catch {
    } finally {
      setBusy(false);
    }
  };
  const canPause = thread.status === "running" || thread.status === "queued";
  const canResume = thread.status === "paused";
  const canStop = flowThreadActive(thread);
  const percent = thread.status === "completed" ? 100 : live?.percent;
  const mode = flowThreadMode(thread);
  const sessionId = resultRunId ? detail?.resultSessionId ?? resultCard?.data.result?.sessionId ?? thread.rootSessionId : thread.rootSessionId;

  return (
    <>
      {back}
      <div className="flow-d-title" style={hueStyle(owner?.hue)}>
        <div className="r1">
          <span className="mono">{thread.id.slice(0, 8)}</span>
          <StatusText thread={thread} percent={live?.percent} />
        </div>
        <h3>{thread.title}</h3>
      </div>
      {percent !== undefined && <Progress value={percent} className="flow-prog" />}
      <dl className="flow-kv">
        <dt>{t("flowMembers")}</dt>
        <dd><FlowAvatar member={owner} size="xs" />{owner?.name ?? thread.ownerAgentId}{owner?.role && <span className="faint">{owner.role}</span>}</dd>
        <dt>{t("flowThreadMode")}</dt>
        <dd>
          <Badge size="sm" tone={mode === "chat" ? "default" : "accent"} data-mode={mode}>{t(THREAD_MODE_LABEL[mode])}</Badge>
        </dd>
        {workspaceName && (
          <>
            <dt>{t("appProjectSpace")}</dt>
            <dd>{workspaceName}</dd>
          </>
        )}
        <dt>{t("flowThreadSession")}</dt>
        <dd>
          <span className="mono">{sessionId.slice(0, 14)}</span>
          <Button variant="ghost" size="xs" onClick={() => openSession(sessionId, thread.projectId)}>{t("flowOpenSession")}</Button>
        </dd>
      </dl>
      {thread.reason && (thread.status === "blocked" || thread.status === "failed" || thread.status === "waiting") && (
        <p className="flow-d-reason">{thread.reason}</p>
      )}
      {thread.steps && thread.steps.length > 0 && (
        <section className="flow-psec">
          <h4 className="flow-d-h"><span>{t("flowPlan")}</span></h4>
          <ol className="flow-steps">
            {thread.steps.map((step, index) => <li key={index} data-s={step.state}>{step.text}</li>)}
          </ol>
        </section>
      )}
      {resultCard && <ResultCard card={resultCard} inThread />}
      {!resultCard && Boolean(thread.handoffs?.length) && (
        <ul className="flow-handoffs">
          {thread.handoffs?.map((handoff) => <HandoffLine key={handoff.id} handoff={handoff} />)}
        </ul>
      )}
      <section className="flow-psec">
        <h4 className="flow-d-h"><span>{t("flowAuditTab")}</span><span className="r">{activity.length}</span></h4>
        <ol className="flow-ledger">
          {activity.map((entry, index) => (
            <li key={`${entry.at}-${index}`} className="flow-lg" data-k={entry.kind} data-s={entry.state}>
              <span className="k" aria-label={entry.kind ? t(FLOW_POINT_LABEL[entry.kind]) : undefined}><PointIcon kind={entry.kind} /></span>
              <span className="x" title={entry.text}>{entry.text}</span>
              <time dateTime={entry.at}>{clockOf(entry.at)}</time>
            </li>
          ))}
          {activity.length === 0 && <li className="flow-empty">{t("flowAuditEmpty")}</li>}
        </ol>
      </section>
      <div className="flow-d-foot">
      {confirmStop ? (
        <div className="flow-d-confirm" role="alertdialog" aria-label={t("flowStop")}>
          <p>{t("flowStopConsequence")}</p>
          <div>
            <Button variant="danger" size="sm" disabled={busy} onClick={() => void run("stop")}>{t("flowStopConfirm")}</Button>
            <Button variant="ghost" size="sm" onClick={() => setConfirmStop(false)}>{t("flowCancel")}</Button>
          </div>
        </div>
      ) : (
        <div className="flow-d-ctl">
          {canPause && <Button variant="secondary" size="sm" disabled={busy} onClick={() => void run("pause")}>{t("flowPause")}</Button>}
          {canResume && <Button variant="secondary" size="sm" disabled={busy} onClick={() => void run("resume")}>{t("flowResume")}</Button>}
          {canStop && <Button variant="danger-soft" size="sm" disabled={busy} onClick={() => setConfirmStop(true)}>{t("flowStop")}</Button>}
          <Button variant="tertiary" size="sm" onClick={() => replyTo(threadId)}>{t("flowAddRequirement")}</Button>
        </div>
      )}
      </div>
    </>
  );
}
