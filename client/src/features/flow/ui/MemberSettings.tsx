












import { useNavigate } from "react-router-dom";
import { useCallback, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { listen } from "../../../shared/core/dom";
import { Button } from "@/shared/ui/ui/Button";
import { Dialog, DialogBody, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/shared/ui/ui/Dialog";
import { Field, FieldError, Input, Label, TextArea } from "@/shared/ui/ui/Field";
import { Select } from "@/shared/ui/ui/Select";
import { InfoTooltip } from "@/shared/ui/ui/InfoTooltip";
import {
  randomFlowMemberShape,
  FLOW_MEMBER_SHAPES,
  flowMemberMode,
  flowMemberPermissionTier,
  flowMemberShape,
  isCollaborationFlowChannelKind,
  type FlowMember,
  type FlowMemberConfig,
  type FlowMemberMode,
  type FlowMemberShape,
  type FlowPermissionTier,
} from "../../../../../packages/contracts/flow";
import { useLocale } from "../../../shared/hooks/useLocale";
import { useShellStore } from "../../../shared/state/shellStore";
import { createFlowMember, deleteFlowMember, leaveFlowChannel } from "../data/flow-directory";
import { createFlowMemberAutosave } from "../data/flow-member-autosave";
import { useLiveBackgroundTasks } from "../../agent-workspace/state/sessionBackgroundTaskIndex";
import { useFlowStore } from "../data/flow-store";
import type { FlowThread } from "../data/flow-types";
import { flowDisplayState, flowThreadAutoWakeable, flowThreadCounts } from "../data/flow-thread-state";
import { FLOW_STATUS_LABEL, FlowAvatar, FlowRing, FlowThreadAutoWakeLamp, IconPlus } from "./flow-bits";
import { FLOW_REASONING_EFFORTS, useFlowMemberOptions, type FlowChoice } from "./member-options";
import { FLOW_DEFAULT_HUE, FLOW_MEMBER_HUES, isDefaultMemberRole } from "./member-templates";
import { QAvatar } from "./q-avatar/QAvatar";
import { qAvatarFill } from "./q-avatar/qAvatarMath";

const EMPTY_MEMBERS: readonly FlowMember[] = Object.freeze([]);
const noSaveError = () => null;
const subscribeToNoSave = () => () => {};

const SHAPE_LABEL: Record<
  FlowMemberShape,
  | "flowMemberShapeCloud"
  | "flowMemberShapeClover"
  | "flowMemberShapeCircle"
  | "flowMemberShapePill"
  | "flowMemberShapeTeardrop"
  | "flowMemberShapeTriangle"
  | "flowMemberShapeSquare"
  | "flowMemberShapeDiamond"
  | "flowMemberShapeHexagon"
  | "flowMemberShapeBean"
> = {
  cloud: "flowMemberShapeCloud",
  clover: "flowMemberShapeClover",
  circle: "flowMemberShapeCircle",
  pill: "flowMemberShapePill",
  teardrop: "flowMemberShapeTeardrop",
  triangle: "flowMemberShapeTriangle",
  square: "flowMemberShapeSquare",
  diamond: "flowMemberShapeDiamond",
  hexagon: "flowMemberShapeHexagon",
  bean: "flowMemberShapeBean",
};

interface Draft {
  name: string;
  role: string;
  hue: number;
  shape: FlowMemberShape;
  profileId?: string;
  model: string;
  reasoningEffort: string;
  instructions: string;
  skillIds: string[];
  mcpServerIds: string[];
  permissionTier: FlowPermissionTier;
  
  mode: FlowMemberMode;
}

function draftOf(member: FlowMemberConfig | undefined, instructions: string, shape = flowMemberShape(member)): Draft {
  return {
    name: member?.name ?? "",
    role: isDefaultMemberRole(member?.role) ? "" : (member?.role ?? ""),
    hue: member?.hue ?? FLOW_DEFAULT_HUE,
    shape,
    profileId: member?.profileId,
    model: member?.model ?? "",
    reasoningEffort: member?.reasoningEffort ?? "",
    instructions: member?.instructions ?? instructions,
    skillIds: [...(member?.skillIds ?? [])],
    mcpServerIds: [...(member?.mcpServerIds ?? [])],
    permissionTier: flowMemberPermissionTier(member ?? {}),
    mode: flowMemberMode(member),
  };
}

function configOf(draft: Draft): FlowMemberConfig {
  return {
    name: draft.name.trim(),
    role: isDefaultMemberRole(draft.role) ? "" : draft.role.trim(),
    hue: draft.hue,
    shape: draft.shape,
    ...(draft.profileId ? { profileId: draft.profileId } : {}),
    ...(draft.model ? { model: draft.model } : {}),
    ...(draft.reasoningEffort ? { reasoningEffort: draft.reasoningEffort } : {}),
    ...(draft.instructions.trim() ? { instructions: draft.instructions.trim() } : {}),
    ...(draft.skillIds.length ? { skillIds: draft.skillIds } : {}),
    ...(draft.mcpServerIds.length ? { mcpServerIds: draft.mcpServerIds } : {}),
    permissionTier: draft.permissionTier,
    mode: draft.mode,
  };
}


function withMissing(choices: FlowChoice[], picked: string[], missing: string): FlowChoice[] {
  const known = new Set(choices.map((c) => c.value));
  return [...choices, ...picked.filter((id) => !known.has(id)).map((id) => ({ value: id, label: `${id}（${missing}）` }))];
}

export function MemberSettings({
  channelId,
  open,
  initialAgentId = null,
  onClose,
  onSelect,
  onCreated,
}: {
  
  channelId?: string;
  open: boolean;
  
  initialAgentId?: string | null;
  onClose: () => void;
  
  onSelect?: (agentId: string | null) => void;
  
  onCreated?: (member: FlowMember, directChannelId: string) => void;
}) {
  const { t } = useLocale();
  const channel = useFlowStore((s) => (channelId ? s.channels[channelId]?.channel : undefined));
  const channelLoad = useFlowStore((s) => (channelId ? s.channelLoad[channelId] : undefined));
  const group = channel && isCollaborationFlowChannelKind(channel.kind) ? channelId : undefined;
  
  
  const fallbackProjectId = useShellStore((s) => s.currentProjectId ?? s.projects[0]?.id ?? null);
  const projectId = channel?.projectId || fallbackProjectId || null;
  const members = useFlowStore((s) => (channelId ? s.channels[channelId]?.members : undefined) ?? EMPTY_MEMBERS);
  const directory = useFlowStore((s) => s.directory);
  const threads = useFlowStore((s) => (channelId ? s.channels[channelId]?.threads : undefined));
  const memberCap = channel?.memberCap ?? 0;
  const options = useFlowMemberOptions(projectId);
  const [selection, setSelection] = useState({ open, initialAgentId, agentId: initialAgentId });
  if (selection.open !== open || (open && selection.initialAgentId !== initialAgentId)) {
    setSelection(open ? { open, initialAgentId, agentId: initialAgentId } : { ...selection, open });
  }
  const activeAgentId = selection.agentId;
  const defaultInstructions = t("flowMemberDefaultInstructions");

  const isNew = !activeAgentId;
  const entry = directory?.find((e) => e.member.agentId === activeAgentId);
  const current: Omit<FlowMember, "joinedSeq"> | undefined = members.find((m) => m.agentId === activeAgentId) ?? entry?.member;
  
  const [draft, setDraft] = useState<Draft>(() => draftOf(current, isNew ? defaultInstructions : ""));
  const [advanced, setAdvanced] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<"leave" | "delete" | null>(null);

  const dialogContext = JSON.stringify([open, channelId, activeAgentId, Boolean(current)]);
  const [form, setForm] = useState<{ context: string; autosave?: ReturnType<typeof createFlowMemberAutosave> }>({ context: "" });
  if (form.context !== dialogContext) {
    if (open) {
      const initialDraft = draftOf(current, isNew ? defaultInstructions : "", isNew ? randomFlowMemberShape() : flowMemberShape(current));
      setForm({ context: dialogContext, autosave: current && createFlowMemberAutosave(current.agentId, configOf(initialDraft)) });
      setDraft(initialDraft);
      setAdvanced(false);
      setError(null);
      setConfirm(null);
    } else setForm({ ...form, context: dialogContext });
  }
  const { autosave } = form;
  const saveError = useSyncExternalStore(autosave?.subscribe ?? subscribeToNoSave, autosave?.getSnapshot ?? noSaveError);

  const mine = useMemo(
    () => (current && threads ? Object.values(threads).filter((th) => th.ownerAgentId === current.agentId) : []),
    [threads, current],
  );
  
  const busyThreads = flowThreadCounts(mine).active;
  const full = isNew && Boolean(group) && memberCap > 0 && members.length >= memberCap;
  const changeDraft = (next: Draft) => {
    setDraft(next);
    autosave?.schedule(next.name.trim() ? configOf(next) : null);
  };
  const set = <K extends keyof Draft>(key: K, value: Draft[K]) => changeDraft({ ...draft, [key]: value });

  const afterAutosave = (action: () => void) => {
    if (saving || (autosave && !draft.name.trim())) return;
    const pending = autosave?.flush();
    if (!pending) {
      action();
      return;
    }
    setSaving(true);
    void pending.then((saved) => {
      setSaving(false);
      if (saved) action();
    });
  };

  const selectMember = (agentId: string | null) => {
    if (agentId !== activeAgentId) {
      afterAutosave(() => onSelect ? onSelect(agentId) : setSelection({ ...selection, agentId }));
    }
  };

  const create = async () => {
    if (!isNew || !draft.name.trim() || full || saving) return;
    setSaving(true);
    setError(null);
    try {
      const created = await createFlowMember(configOf(draft), projectId, group);
      onCreated?.(created.member, created.directChannelId);
      if (group && onSelect) onSelect(created.member.agentId);
      else onClose();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setSaving(false);
    }
  };

  const remove = async () => {
    if (!current) return;
    setSaving(true);
    setError(null);
    try {
      if (confirm === "leave" && group) await leaveFlowChannel(group, current.agentId);
      else await deleteFlowMember(current.agentId);
      onClose();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
      setConfirm(null);
    } finally {
      setSaving(false);
    }
  };

  const modelChoices = withMissing(options.models, draft.model ? [draft.model] : [], t("flowMemberUnavailable"));
  const invalidName = Boolean(current) && !draft.name.trim();
  const groupsIn = entry?.channels.filter((c) => isCollaborationFlowChannelKind(c.kind)).length ?? 0;
  
  
  const noModel = options.models.length === 0;
  const canCreate = Boolean(draft.name.trim()) && !full && !noModel;
  const close = () => afterAutosave(onClose);

  if (!isNew && !current) {
    const waiting = !directory && channelLoad !== "ready" && channelLoad !== "error";
    return (
      <Dialog open={open} onClose={close}>
        <DialogContent className="flow-ms">
            <DialogHeader><DialogTitle>{t("flowMemberSettings")}</DialogTitle></DialogHeader>
            <DialogBody role="status">{t(waiting ? "commonLoading" : "flowLoadFailed")}</DialogBody>
            <DialogFooter><Button onClick={close}>{t("flowClose")}</Button></DialogFooter>
        </DialogContent>
      </Dialog>
    );
  }

  return (
    <Dialog open={open} onClose={close}>
      <DialogContent size={group && current ? "lg" : "md"} className="flow-ms flow-ms-hire" data-hire-gaze="">
          {group && current && (
            <nav className="flow-ms-people" aria-label={t("flowMembers")}>
              {members.map((member) => (
                <button
                  key={member.agentId}
                  type="button"
                  className="flow-ms-person"
                  aria-current={member.agentId === current.agentId ? "true" : undefined}
                  disabled={saving}
                  onClick={() => selectMember(member.agentId)}
                >
                  <FlowAvatar member={member} size="xs" />
                  <span>{member.name}</span>
                </button>
              ))}
              <button
                type="button"
                className="flow-ms-person add"
                disabled={saving || (memberCap > 0 && members.length >= memberCap)}
                title={memberCap > 0 && members.length >= memberCap ? t("flowMemberFull") : undefined}
                onClick={() => selectMember(null)}
              >
                <IconPlus />{t("flowMemberNew")}
              </button>
            </nav>
          )}
          <DialogHeader className="flow-ms-hero">
            <DialogTitle className={isNew ? "sr" : undefined}>{current ? t("flowMemberEditTitle", { name: current.name }) : t("flowMemberHireTitle")}</DialogTitle>
            <HireShapePicker
              name={draft.name || "bot"}
              hue={draft.hue}
              shape={draft.shape}
              seed={current?.agentId ?? `hire:${draft.hue}`}
              disabled={saving}
              onChange={(shape) => set("shape", shape)}
            />
          </DialogHeader>

          <DialogBody className="flow-ms-form">
            {error && <p role="alert" className="flow-ms-err">{error}</p>}
            {saveError && <p role="alert" className="flow-ms-err">{t("flowMemberSaveFailed", { error: saveError })}</p>}
            {full && <p role="alert" className="flow-ms-err">{t("flowMemberFull")}</p>}
            {noModel && isNew && <LlmConfigNotice />}

            <Field invalid={invalidName} className="flow-ms-field">
              <Label>{t("flowMemberName")}</Label>
              <Input
                value={draft.name}
                maxLength={40}
                disabled={saving}
                placeholder={t("flowMemberNamePlaceholder")}
                onChange={(e) => set("name", e.target.value)}
              />
              {invalidName && <FieldError>{t("flowMemberRequired")}</FieldError>}
            </Field>

            <div className="flow-ms-hues" role="radiogroup" aria-label={t("flowMemberColor")}>
              <span className="flow-ms-hues-label">{t("flowMemberColor")}</span>
              {FLOW_MEMBER_HUES.map((hue) => (
                <button
                  key={hue}
                  type="button"
                  role="radio"
                  className="flow-ms-swatch"
                  aria-checked={draft.hue === hue}
                  aria-label={`${t("flowMemberColor")} ${hue}`}
                  style={{ background: qAvatarFill(hue) }}
                  disabled={saving}
                  onClick={() => set("hue", hue)}
                />
              ))}
            </div>

            <div className="flow-ms-super">
              <label className="flow-ms-check">
                <input
                  type="checkbox"
                  checked={draft.mode === "super"}
                  disabled={saving}
                  
                  onChange={(e) => set("mode", e.target.checked ? "super" : "auto")}
                />
                <span>{t("flowMemberSuperMode")}</span>
              </label>
              <InfoTooltip label={t("flowMemberModeHint")}>{t("flowMemberModeHint")}</InfoTooltip>
            </div>

            <Select
              label={t("flowMemberModel")}
              value={draft.model}
              disabled={saving}
              onChange={(v) => set("model", v ?? "")}
              options={[{ value: "", label: t("flowMemberModelDefault") }, ...modelChoices]}
            />

            <fieldset className="flow-ms-tier" role="radiogroup" aria-label={t("flowPermission")}>
              <legend>{t("flowPermission")}</legend>
              {([
                ["unrestricted", t("flowPermissionFree"), t("flowPermissionFreeHint")],
                ["auto", t("flowPermissionAuto"), t("flowPermissionAutoHint")],
              ] as const).map(([value, label, hint]) => (
                <button
                  key={value}
                  type="button"
                  role="radio"
                  aria-checked={draft.permissionTier === value}
                  data-tier={value}
                  disabled={saving}
                  onClick={() => set("permissionTier", value)}
                >
                  <i aria-hidden="true" />
                  <span><b>{label}</b><small>{hint}</small></span>
                </button>
              ))}
            </fieldset>
            <p className="flow-ms-note">{t("flowPermissionNote")}</p>

            <div className="flow-ms-adv">
              <button
                type="button"
                className="flow-ms-adv-toggle"
                aria-expanded={advanced}
                onClick={() => setAdvanced((openAdv) => !openAdv)}
              >
                {t("flowMemberAdvanced")}
              </button>
              {advanced && (
                <div className="flow-ms-adv-body">
                  <Select
                    label={t("flowMemberEffort")}
                    value={draft.reasoningEffort}
                    disabled={saving}
                    onChange={(v) => set("reasoningEffort", v ?? "")}
                    options={[
                      { value: "", label: t("flowMemberModelDefault") },
                      ...withMissing(FLOW_REASONING_EFFORTS.map((e) => ({ value: e, label: e })), draft.reasoningEffort ? [draft.reasoningEffort] : [], t("flowMemberUnavailable")),
                    ]}
                  />
                  <Field>
                    <Label>{t("flowMemberInstructions")}</Label>
                    <TextArea rows={4} maxLength={8000} disabled={saving} value={draft.instructions} placeholder={t("flowMemberInstructionsPlaceholder")} onChange={(e) => set("instructions", e.target.value)} />
                  </Field>
                </div>
              )}
            </div>

            {current && channelId && (
              <section className="flow-ms-history" aria-label={t("flowMemberTabHistory")}>
                <h3>{t("flowMemberTabHistory")}</h3>
                <HistoryList threads={mine} channelId={channelId} onOpen={(id) => afterAutosave(() => useFlowStore.getState().setDrawer({ open: true, threadId: id }))} />
              </section>
            )}
          </DialogBody>
          {isNew && (
            <DialogFooter className="flow-ms-foot">
              <span className="sp" />
              <Button disabled={saving} onClick={onClose}>{t("flowCancel")}</Button>
              <Button variant="primary" pending={saving} disabled={!canCreate} onClick={() => void create()}>{t("flowMemberCreateAndChat")}</Button>
            </DialogFooter>
          )}
          {current && (
            <DialogFooter className="flow-ms-foot">
              {confirm ? (
                <div className="flow-d-confirm" role="alertdialog" aria-label={confirm === "leave" ? t("flowMemberRemove") : t("flowMemberDelete")}>
                  <p>
                    {busyThreads
                      ? t("flowMemberRemoveBusy", { n: busyThreads })
                      : confirm === "leave"
                        ? t("flowMemberRemoveConsequence", { name: current.name })
                        : t("flowMemberDeleteConsequence", { name: current.name, n: groupsIn })}
                  </p>
                  <div>
                    <Button variant="danger" size="sm" disabled={busyThreads > 0} pending={saving} onClick={() => afterAutosave(() => void remove())}>
                      {confirm === "leave" ? t("flowMemberRemove") : t("flowMemberDeleteConfirm")}
                    </Button>
                    <Button variant="ghost" size="sm" onClick={() => setConfirm(null)}>{t("flowCancel")}</Button>
                  </div>
                </div>
              ) : (
                <>
                  {group && <Button variant="danger-soft" disabled={saving} onClick={() => setConfirm("leave")}>{t("flowMemberRemove")}</Button>}
                  <Button variant={group ? "ghost" : "danger-soft"} disabled={saving} onClick={() => setConfirm("delete")}>{t("flowMemberDelete")}</Button>
                </>
              )}
              <span className="sp" />
              {saveError && <Button disabled={saving} onClick={() => void autosave?.flush()}>{t("flowRetry")}</Button>}
              <Button disabled={saving} onClick={close}>{t("flowClose")}</Button>
            </DialogFooter>
          )}
      </DialogContent>
    </Dialog>
  );
}






function LlmConfigNotice() {
  const { t } = useLocale();
  const navigate = useNavigate();
  return (
    <p role="status" className="flow-ms-note flow-ms-llm">
      {t("flowMemberLlmMissing")}{" "}
      <Button size="sm" variant="ghost" onClick={() => navigate("/settings")}>{t("flowMemberLlmGoSettings")}</Button>
    </p>
  );
}

function HireShapePicker({
  name,
  hue,
  shape,
  seed,
  disabled,
  onChange,
}: {
  name: string;
  hue: number;
  shape: FlowMemberShape;
  seed: string;
  disabled?: boolean;
  onChange: (shape: FlowMemberShape) => void;
}) {
  const { t } = useLocale();
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  
  
  const attachShapeMenu = useCallback((node: HTMLDivElement | null) => {
    if (!node) return;
    const stopPointer = listen(document, "pointerdown", (event) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    });
    const stopKey = listen(
      document,
      "keydown",
      (event) => {
        if (event.key !== "Escape") return;
        event.preventDefault();
        event.stopPropagation();
        setOpen(false);
      },
      {
        capture: true,
      },
    );
    return () => {
      stopPointer?.();
      stopKey?.();
    };
  }, []);

  return (
    <div ref={rootRef} className="flow-ms-face-wrap">
      <button
        type="button"
        className="flow-ms-face"
        aria-label={t("flowMemberShapePicker")}
        aria-expanded={open}
        aria-haspopup="dialog"
        disabled={disabled}
        onClick={() => setOpen((value) => !value)}
      >
        <FlowAvatar
          member={{ name, hue, shape }}
          seed={seed}
          size="hero"
          gaze
          cycle
        />
      </button>
      {open && (
        <div className="flow-ms-shapes" role="dialog" aria-label={t("flowMemberShapePicker")} ref={attachShapeMenu}>
          <div className="flow-ms-shape-grid" role="radiogroup" aria-label={t("flowMemberShapePicker")}>
            {FLOW_MEMBER_SHAPES.map((value) => (
              <button
                key={value}
                type="button"
                role="radio"
                className="flow-ms-shape"
                aria-checked={shape === value}
                onClick={() => {
                  onChange(value);
                  setOpen(false);
                }}
              >
                <QAvatar seed={`shape:${value}`} hue={hue} shape={value} size="sm" preview reduceMotion />
                <span>{t(SHAPE_LABEL[value])}</span>
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

function HistoryList({ threads, channelId, onOpen }: { threads: FlowThread[]; channelId: string; onOpen: (id: string) => void }) {
  const { t } = useLocale();
  const people = useFlowStore((s) => s.channels[channelId]?.people);
  if (!threads.length) return <p className="flow-empty">{t("flowNoThreads")}</p>;
  const sorted = [...threads].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  const counts = flowThreadCounts(sorted);
  return (
    <>
      <div className="flow-ms-stats">
        <span><b>{sorted.length}</b>{t("flowMemberStatTotal")}</span>
        <span><b>{counts.completed}</b>{t("flowStatusCompleted")}</span>
        <span><b>{counts.active}</b>{t("flowThreadsOnPlate")}</span>
      </div>
      <div className="flow-tl">
        {sorted.map((thread) => (
          <MemberThreadRow key={thread.id} thread={thread} owner={people?.[thread.ownerAgentId]} onOpen={onOpen} />
        ))}
      </div>
    </>
  );
}

function MemberThreadRow({
  thread,
  owner,
  onOpen,
}: {
  thread: FlowThread;
  owner: FlowMember | undefined;
  onOpen: (threadId: string) => void;
}) {
  const { t } = useLocale();
  const autoWake = flowThreadAutoWakeable(thread.status, useLiveBackgroundTasks(thread.rootSessionId));
  return (
    <button type="button" className="flow-trow" onClick={() => onOpen(thread.id)}>
      <FlowRing state={flowDisplayState(thread.status)} />
      <span className="x"><b>{thread.title}</b><small>{thread.id} · {t(FLOW_STATUS_LABEL[thread.status])}</small></span>
      <FlowThreadAutoWakeLamp active={autoWake} />
      <FlowAvatar member={owner} size="xs" />
    </button>
  );
}
