import { useCallback, useId, useMemo, useRef } from "react";

import { subscribeFrame } from "../../shared/core/frameTicker";
import { Button } from "@headlessui/react";
import { ChevronDown } from "@/shared/ui/icons";
import { ThinkingStateMark, isThinkingStateLive, thinkingStateForTool, type ThinkingStateId } from "@/shared/ui/thinking-state";
import { useLocale } from "../../shared/hooks/useLocale";
import type { TurnContentBlock } from "./buildInterleavedTurns";
import { conversationActivityLiveLabel, conversationActivitySummary, conversationToolAction } from "./conversationActivity";
import { toolCallDisplayStatus } from "./toolCallPresentation";
import { flattenToolBlocks } from "./toolCallUtils";
import { parseFileLink, type FileLinkTarget, type ToolFileLinks } from "./fileLink";
import { useTranscriptSession } from "./SessionTranscriptContext";
import { openWorkspaceFile } from "./state/sessionWorkspaceStore";
import { toolRoundRows } from "./ToolCallRoundPanel";
import { useActivityDisclosure } from "./useActivityDisclosure";
import { ActivityDisclosure } from "./ActivityDisclosure";
import { ActivityLiveLine } from "./ActivityLiveLine";
import { ActivityRunClock } from "./ActivityRunClock";
import { ActivityRowList } from "./ActivityRowList";









const readerOpenedGroups = new Set<string>();
const MAX_READER_OPENED_GROUPS = 200;
function rememberReaderOpened(key: string) {
  if (readerOpenedGroups.has(key)) return;
  readerOpenedGroups.add(key);
  if (readerOpenedGroups.size > MAX_READER_OPENED_GROUPS)
    readerOpenedGroups.delete(readerOpenedGroups.values().next().value!);
}





function useToolFileLinks(): ToolFileLinks | undefined {
  const { sessionId, workspacePath, roots } = useTranscriptSession();
  const resolve = useCallback(
    (raw: string) => parseFileLink(raw, undefined, workspacePath, roots),
    [workspacePath, roots],
  );
  const open = useCallback(
    (target: FileLinkTarget) => {
      if (!sessionId) return;
      openWorkspaceFile(sessionId, target.path, target.line, target.rootId, target.rootName);
    },
    [sessionId],
  );
  return useMemo(
    () => (sessionId ? { resolve, open } : undefined),
    [open, resolve, sessionId],
  );
}

function ActivityRows({ blocks, working, streaming, rememberKey, fileLinks }: {
  blocks: TurnContentBlock[];
  working: boolean;
  streaming: boolean;
  rememberKey?: string;
  fileLinks?: ToolFileLinks;
}) {
  const calls = flattenToolBlocks(blocks);
  const thought = useMemo(
    () => [...blocks].reverse().find((block) => block.type === "thinking"),
    [blocks],
  );
  
  
  const rows = useMemo(
    () =>
      toolRoundRows(blocks.filter((block) => !(working && block === thought && calls.length)), {
        isStreaming: streaming,
        rememberKey,
        individual: true,
        fileLinks,
      }).map((row) => ({
        key: row.key,
        node: <div className="session-flow-entry" data-process data-activity>{row.node}</div>,
      })),
    [blocks, calls.length, fileLinks, rememberKey, streaming, thought, working],
  );
  return (
    <ActivityRowList
      rememberKey={rememberKey}
      rows={rows}
      animate={streaming}
    />
  );
}


function liveGroupMark(calls: import("./buildInterleavedTurns").ToolCallView[]): { state: ThinkingStateId; live: boolean } {
  if (calls.length === 0) return { state: "think", live: false };
  let fallback: ThinkingStateId = "think";
  for (const call of calls) {
    const status = toolCallDisplayStatus(call);
    const state = thinkingStateForTool(conversationToolAction(call), status);
    if (state && isThinkingStateLive(status)) return { state, live: true };
    if (state) fallback = state;
  }
  return { state: fallback, live: false };
}

export function ConversationActivityGroup({ blocks, rememberKey, startedAt, working, streaming, defaultExpanded, holdOpen = false }: {
  blocks: TurnContentBlock[];
  rememberKey?: string;
  
  startedAt?: string;
  working: boolean;
  streaming: boolean;
  defaultExpanded?: boolean;
  




  holdOpen?: boolean;
}) {
  const { locale } = useLocale();
  const { sessionId } = useTranscriptSession();
  
  const scopedKey = rememberKey ? `${sessionId ?? "standalone"}:${rememberKey}` : undefined;
  const calls = flattenToolBlocks(blocks);
  const fileLinks = useToolFileLinks();
  
  const liveKey = calls[0] ? `${sessionId ?? "standalone"}:${calls[0].id}` : undefined;
  
  const holdExpanded = holdOpen && Boolean(liveKey && readerOpenedGroups.has(liveKey));
  const [expanded, toggle] = useActivityDisclosure(
    scopedKey ? `process:${scopedKey}` : undefined,
    defaultExpanded ?? holdExpanded,
  );
  
  
  const onToggle = useCallback(() => {
    if (!expanded && liveKey) rememberReaderOpened(liveKey);
    toggle();
  }, [expanded, liveKey, toggle]);
  const id = useId();
  
  const runStartedAt = useMemo(() => {
    const stepStart = startedAt ? Date.parse(startedAt) : Number.NaN;
    if (Number.isFinite(stepStart)) return stepStart;
    let earliest = Infinity;
    for (const call of calls) {
      const raw = call.execution?.startedAt ?? call.startedAt;
      const ms = raw ? Date.parse(raw) : Number.NaN;
      if (Number.isFinite(ms) && ms < earliest) earliest = ms;
    }
    return Number.isFinite(earliest) ? earliest : null;
  }, [calls, startedAt]);
  const summary = conversationActivitySummary(calls, locale);
  const label = working
    ? conversationActivityLiveLabel(calls, locale)
    : summary.text || (locale === "zh" ? "思考过程" : "Thought process");
  
  
  const metaLeft = useRef<number | null>(null);
  const attachMeta = useCallback(
    (node: HTMLSpanElement | null) => {
      if (!node || (!working && metaLeft.current === null)) return;
      let animation: Animation | undefined;
      const stop = subscribeFrame(() => {
        stop();
        const left = node.getBoundingClientRect().left;
        const previous = metaLeft.current;
        metaLeft.current = working ? left : null;
        if (previous === null || Math.abs(previous - left) < 0.5 ||
            window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches) return;
        animation = node.animate(
          [{ transform: `translateX(${previous - left}px)` }, { transform: "translateX(0)" }],
          { duration: 200, easing: "cubic-bezier(.2, .7, .3, 1)" },
        );
      });
      return () => {
        stop();
        animation?.cancel();
      };
    },
    [label, working],
  );
  const mark = liveGroupMark(calls);
  return (
    <section
      className="session-activity-group"
      data-live={working || undefined}
      data-expanded={expanded}
    >
      <Button type="button" className="session-process-trigger" onClick={onToggle} aria-expanded={expanded} aria-controls={id} aria-label={working ? label : undefined} data-activity-toggle="">
        {working && (
          <ThinkingStateMark className="session-process-symbol" state={mark.state} live intermittent size={18} />
        )}
        {working ? <ActivityLiveLine text={label} /> : <span className="session-process-summary">{label}</span>}
        <span ref={attachMeta} className="session-process-meta">
          {working && <ActivityRunClock startedAt={runStartedAt} running />}
          <ChevronDown size={14} className="session-process-chevron" aria-hidden="true" />
        </span>
      </Button>
      <ActivityDisclosure open={expanded} id={id} className="session-process-window">
        <ActivityRows blocks={blocks} working={working} streaming={streaming} rememberKey={scopedKey} fileLinks={fileLinks} />
      </ActivityDisclosure>
    </section>
  );
}
