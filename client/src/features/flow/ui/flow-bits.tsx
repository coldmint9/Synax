import type { CSSProperties, ReactNode } from "react";
import { QAvatar, type QAvatarMotionState } from "./q-avatar";
import { useLocale } from "../../../shared/hooks/useLocale";
import type { I18nKey } from "../../../shared/lib/i18n";
import { Badge, type Tone } from "../../../shared/ui/ui/Display";
import { Check, X, ShieldCheck, FileText, Pencil, Terminal, Globe } from "../../../shared/ui/icons";
import type { FlowDisplayState } from "../data/flow-thread-state";
import {
  type FlowActivityKind,
  type FlowMember,
  type FlowThreadStatus,
} from "../data/flow-types";



export const FLOW_STATUS_LABEL: Record<FlowThreadStatus, I18nKey> = {
  blocked: "flowStatusBlocked",
  failed: "flowStatusFailed",
  waiting: "flowStatusWaiting",
  paused: "flowStatusPaused",
  stopped: "flowStatusStopped",
  running: "flowStatusRunning",
  queued: "flowStatusQueued",
  completed: "flowStatusCompleted",
};

export function threadStatusLabel(status: FlowThreadStatus, reason?: string): I18nKey {
  return status === "waiting" && (reason === "待验" || reason?.startsWith("待验：")) ? "flowStatusAwaitingVerification" : FLOW_STATUS_LABEL[status];
}


export const FLOW_POINT_LABEL: Record<FlowActivityKind, I18nKey> = {
  read: "flowPointRead",
  write: "flowPointWrite",
  exec: "flowPointExec",
  high: "flowPointHigh",
  net: "flowPointNet",
  tool: "flowPointTool",
};


export function clockOf(iso: string, seconds = false): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(d.getHours())}:${pad(d.getMinutes())}${seconds ? `:${pad(d.getSeconds())}` : ""}`;
}

export const hueStyle = (hue: number | undefined): CSSProperties => ({ ["--h" as string]: hue ?? 250 });

export function initialOf(name: string | undefined, fromEnd = true): string {
  const chars = [...(name ?? "").trim()];
  if (!chars.length) return "·";
  return fromEnd ? chars[chars.length - 1] : chars[0];
}






export function FlowAvatar({
  member,
  size,
  busy,
  state,
  mono,
  label,
  seed,
  interactive,
  gaze,
  cycle,
  still,
  idleTricks,
}: {
  member?: Pick<FlowMember, "name" | "hue" | "shape"> & { agentId?: string } | null;
  size?: "sm" | "xs" | "lg" | "hero";
  busy?: boolean;
  
  state?: QAvatarMotionState;
  mono?: boolean;
  
  label?: string;
  
  seed?: string;
  interactive?: boolean;
  
  gaze?: boolean;
  
  cycle?: boolean;
  
  still?: boolean;
  idleTricks?: boolean;
}) {
  const cls = ["flow-av", size, mono ? "mono" : "", busy ? "busy" : ""].filter(Boolean).join(" ");
  if (mono) {
    return (
      <span className={cls} style={hueStyle(member?.hue)} data-busy={busy ? "" : undefined} aria-hidden="true">
        {label ?? initialOf(member?.name)}
      </span>
    );
  }
  const faceSeed = seed || member?.agentId || member?.name || "bot";
  const faceSize = size === "xs" || size === "sm" || size === "lg" || size === "hero" ? size : "md";
  return (
    <span className={cls} style={hueStyle(member?.hue)} data-busy={busy ? "" : undefined} aria-hidden="true">
      <QAvatar
        seed={faceSeed}
        hue={member?.hue}
        shape={member?.shape}
        state={state ?? (busy ? "working" : "idle")}
        size={faceSize}
        interactive={interactive}
        gaze={gaze}
        cycle={cycle}
        reduceMotion={still || undefined}
        idleTricks={idleTricks}
      />
    </span>
  );
}





export function FlowRing({ percent, state }: { percent?: number; state?: FlowDisplayState }) {
  const indeterminate = state === "run" && percent === undefined;
  const p = state === "done" ? 1 : indeterminate ? 0.25 : Math.max(0, Math.min(1, (percent ?? 0) / 100));
  return (
    <span
      className="flow-ring"
      data-state={state}
      data-indeterminate={indeterminate || undefined}
      style={{ ["--p" as string]: p.toFixed(3) }}
      aria-hidden="true"
    >
      <svg viewBox="0 0 24 24">
        <circle className="t" cx="12" cy="12" r="9.5" />
        <circle className="v" cx="12" cy="12" r="9.5" pathLength={1} />
      </svg>
      <svg className="ck" viewBox="0 0 24 24">
        <path d="M5 12.5l4.5 4.5L19 7.5" />
      </svg>
    </span>
  );
}






export {
  Check as IconCheck,
  X as IconX,
  ChevronLeft as IconBack,
  Send as IconSend,
  List as IconMenu,
  Users as IconPeople,
  ShieldCheck as IconShield,
  Plus as IconPlus,
  MessageCircleQuestion as IconInbox,
  SlidersHorizontal as IconSliders,
  List as IconList,
  Users as IconUsers,
  Search as IconSearch,
  Sparkles as IconSpark,
  ChevronDown as IconDown,
  ChevronRight as IconRight,
  Pause as IconPause,
  Play as IconPlay,
  CircleX as IconStop,
  ChevronRight as IconHandoff,
  RotateCcw as IconUndo,
  MessageSquare as IconMsg,
  ExternalLink as IconLink,
  CircleCheck as IconCheckCircle,
  Zap as IconZap,
  FileText as IconFile,
  Pencil as IconEdit,
  Terminal as IconTerm,
  Globe as IconGlobe,
  Paperclip as IconClip,
  Folder as IconWorkspace,
} from "../../../shared/ui/icons";

const STATUS_TONE: Record<FlowThreadStatus, Tone> = {
  running: "accent",
  queued: "default",
  waiting: "warning",
  blocked: "warning",
  completed: "success",
  failed: "danger",
  stopped: "danger",
  paused: "default",
};


export function FlowThreadAutoWakeLamp({ active }: { active: boolean }) {
  const { t } = useLocale();
  if (!active) return null;
  return (
    <span
      className="flow-trow-lamp"
      role="img"
      aria-label={t("sessionAutoWakePending")}
      title={t("sessionAutoWakePending")}
    />
  );
}

export function StatusPill({ status, children }: { status: FlowThreadStatus; children: ReactNode }) {
  return (
    <Badge tone={STATUS_TONE[status]} className="flow-pill" data-status={status}>
      <i className="flow-pill-dot" aria-hidden="true" />
      {children}
    </Badge>
  );
}


export function PointIcon({ kind }: { kind?: FlowActivityKind }) {
  if (kind === "write") return <Pencil />;
  if (kind === "exec") return <Terminal />;
  if (kind === "net") return <Globe />;
  if (kind === "high") return <ShieldCheck />;
  return <FileText />;
}

export function FlowStamp({ tone, children }: { tone: "ok" | "no"; children: ReactNode }) {
  return (
    <span className={`flow-stamp ${tone}`} role="status">
      {tone === "ok" ? <Check /> : <X />}
      {children}
    </span>
  );
}


export { TypingDots } from "../../../shared/ui/TypingDots";

