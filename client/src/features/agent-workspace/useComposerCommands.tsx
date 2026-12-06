import { composerMenuPosition } from "./composerMenuPosition";
import { composerErrorText } from "./composerErrorPresentation";
import { createPortal } from "react-dom";
import { ComposerContextPicker } from "./ComposerContextPicker";
import {
  useCallback,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type CSSProperties,
} from "react";
import { X } from "@/shared/ui/icons";
import {
  createFrameCoalescer,
  listen,
  observeResize,
} from "../../shared/core/dom";
import {
  agentRuntimeApi,
  type AgentSessionMode,
  type TurnReference,
  type TurnReferenceOption,
} from "../../adapters/transport/agentRuntime";
import { addSessionLiveListener } from "../../adapters/transport/sessionLiveClient";
import { useLocale } from "../../shared/hooks/useLocale";
import { turnReferenceIcon, turnReferenceKindLabel } from "./turnReferences";
import { MAX_COMPOSER_REFERENCES } from "./state/sessionComposerDraftStore";
import { useAgentSessionStore } from "./state/agentSessionStore";
import { enqueueLiveEvent } from "./state/liveEventQueue";
import {
  ComposerSlashMenu,
  type SlashMenuRow,
} from "./composer/ComposerSlashMenu";
import { ComposerCommandStatus } from "./composer/ComposerCommandStatus";
import type { ComposerContextUsage } from "./contextUsage";
import {
  searchSlashCommands,
  slashCommandsFor,
  slashDescription,
  slashTitle,
  type SlashCommand,
} from "./composer/composerSlashCommands";
import type { QuickAction } from "../quick-actions/quickActions";
import { findSlashQuery, type SlashQuery } from "./composer/slashQuery";


type Entry = {
  row: SlashMenuRow;
  command?: SlashCommand;
  reference?: TurnReferenceOption;
};

export function useComposerCommands({
  projectId,
  sessionId,
  backendId,
  model,
  content,
  setContent,
  references,
  setReferences,
  mode,
  pendingMode,
  modeEnabled,
  modeSwitchDeferred,
  compactDisabled,
  contextUsage,
  quickActions,
  onQuickActionAttach,
  onModeChange,
  disabled,
  onAttachFiles,
  onOpenSideChat,
  allowSubagents = true,
}: {
  projectId: string;
  sessionId?: string;
  backendId: string;
  model?: string;
  content: string;
  setContent: (value: string) => void;
  references: TurnReference[];
  setReferences: (value: TurnReference[]) => void;
  mode: AgentSessionMode | "plan_node";
  
  pendingMode: AgentSessionMode | null;
  modeEnabled: boolean;
  
  modeSwitchDeferred: boolean;
  compactDisabled?: boolean;
  contextUsage?: ComposerContextUsage | null;
  quickActions?: readonly QuickAction[];
  onQuickActionAttach?: (action: QuickAction) => void;
  onModeChange: (value: AgentSessionMode) => Promise<void>;
  disabled: boolean;
  onAttachFiles?: (files: File[]) => void;
  onOpenSideChat?: () => void;
  allowSubagents?: boolean;
}) {
  const { locale } = useLocale(),
    zh = locale === "zh";
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const listId = useId();
  const [contextOpen, setContextOpen] = useState(false);
  const [query, setQuery] = useState<SlashQuery | null>(null);
  const [options, setOptions] = useState<TurnReferenceOption[]>([]);
  const [active, setActive] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [compactActive, setCompactActive] = useState(false);
  const [menuPosition, setMenuPosition] = useState<CSSProperties>({
    left: 16,
    bottom: 16,
    width: 384,
    maxHeight: 360,
  });
  
  
  const menuScopeKey = `${sessionId ?? ""}\u0000${projectId}\u0000${backendId}\u0000${disabled ? "1" : "0"}`;
  const menuScopeRef = useRef(menuScopeKey);
  if (menuScopeRef.current !== menuScopeKey) {
    menuScopeRef.current = menuScopeKey;
    setContextOpen(false);
    setQuery(null);
    setOptions([]);
    setActive(0);
    setLoading(false);
    setError("");
  }
  const compactScopeKey = `${sessionId ?? ""}\u0000${projectId}\u0000${backendId}`;
  const compactScopeRef = useRef(compactScopeKey);
  if (compactScopeRef.current !== compactScopeKey) {
    compactScopeRef.current = compactScopeKey;
    setCompactActive(false);
  }
  const native = backendId === "native";
  const commands = useMemo(
    () => slashCommandsFor(quickActions ?? []),
    [quickActions],
  );
  const compactionNotice = useAgentSessionStore((state) =>
    state.selectedSessionId === sessionId ? state.contextCompactionNotice : null,
  );
  const compactRunning = compactionNotice?.status === "running";

  






  const fetchTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const fetchGenerationRef = useRef(0);
  const requestedQueryRef = useRef<string | null>(null);

  const cancelReferenceFetch = useCallback(() => {
    fetchGenerationRef.current += 1;
    if (fetchTimerRef.current !== null) {
      clearTimeout(fetchTimerRef.current);
      fetchTimerRef.current = null;
    }
  }, []);

  const closeQuery = useCallback(() => {
    requestedQueryRef.current = null;
    cancelReferenceFetch();
    setQuery(null);
    setLoading(false);
  }, [cancelReferenceFetch]);

  const applyQuery = useCallback(
    (next: SlashQuery | null) => {
      setQuery(next);
      const requestKey = next?.reference
        ? `${next.reference}\u0000${next.search}`
        : null;
      
      
      if (requestKey === requestedQueryRef.current) return;
      requestedQueryRef.current = requestKey;
      cancelReferenceFetch();
      if (!next?.reference) {
        setLoading(false);
        return;
      }
      setOptions([]);
      setLoading(true);
      setError("");
      const generation = fetchGenerationRef.current;
      fetchTimerRef.current = setTimeout(() => {
        fetchTimerRef.current = null;
        void agentRuntimeApi
          .listReferenceOptions(
            projectId,
            next.reference!,
            next.search,
            sessionId,
          )
          .then((result) => {
            if (fetchGenerationRef.current === generation)
              setOptions(result.items);
          })
          .catch((err) => {
            if (fetchGenerationRef.current === generation)
              setError(err instanceof Error ? err.message : String(err));
          })
          .finally(() => {
            if (fetchGenerationRef.current === generation) setLoading(false);
          });
      }, 150);
    },
    [projectId, sessionId, cancelReferenceFetch],
  );

  
  
  const attachCompactLive = useCallback(
    (node: HTMLSpanElement | null) => {
      if (!node || !sessionId || !compactRunning) return;
      return addSessionLiveListener(sessionId, (event) => {
        if (
          [
            "context_compaction_state",
            "context_compacted",
            "context_compaction_failed",
          ].includes(event.type)
        )
          enqueueLiveEvent(event, sessionId);
      });
    },
    [sessionId, compactRunning],
  );

  const dismissMenu = useCallback(
    (event: PointerEvent) => {
      if (
        !menuRef.current?.contains(event.target as Node) &&
        event.target !== inputRef.current
      )
        closeQuery();
    },
    [closeQuery],
  );

  



  const attachMenuLifecycle = useCallback(
    (node: HTMLDivElement | null) => {
      if (!node) return;
      const stopDismiss = listen(document, "pointerdown", dismissMenu);
      return () => {
        stopDismiss?.();
        requestedQueryRef.current = null;
        cancelReferenceFetch();
      };
    },
    [dismissMenu, cancelReferenceFetch],
  );

  



  const attachMenuLayout = useCallback(
    (node: HTMLDivElement | null) => {
      if (!node) return;
      const layout = createFrameCoalescer(() => {
        const rect = (
          inputRef.current?.closest(".agent-dock-composer") ?? inputRef.current
        )?.getBoundingClientRect();
        if (rect) {
          const viewport = window.visualViewport;
          setMenuPosition(
            composerMenuPosition(rect, {
              width: viewport?.width ?? window.innerWidth,
              height: viewport?.height ?? window.innerHeight,
              layoutHeight: window.innerHeight,
              top: viewport?.offsetTop,
              left: viewport?.offsetLeft,
            }),
          );
        }
        menuRef.current
          ?.querySelector(`[id="${CSS.escape(listId)}-${active}"]`)
          ?.scrollIntoView({ block: "nearest" });
      });
      layout.schedule();
      const stops = [
        observeResize(inputRef.current, layout.schedule),
        listen(window, "resize", layout.schedule),
        listen(window, "scroll", layout.schedule, { capture: true }),
        listen(window.visualViewport, "resize", layout.schedule),
        listen(window.visualViewport, "scroll", layout.schedule),
      ];
      return () => {
        layout.cancel();
        for (const stop of stops) stop?.();
      };
    },
    [active, listId, references.length, mode],
  );

  const unavailable = (command: SlashCommand): string | undefined => {
    if (command.kind === "compact") {
      if (!sessionId) return zh ? "发送后可用" : "After first message";
      if (!native)
        return zh ? "此后端自行管理上下文" : "Managed by this backend";
      if (compactDisabled || compactRunning)
        return zh ? "当前任务结束后可用" : "After the current run";
    }
    if (
      command.kind === "reference" &&
      command.referenceKind !== "file" &&
      !native
    )
      return zh ? "由此后端的原生配置管理" : "Managed by this backend";
    if (command.referenceKind === "subagent" && !allowSubagents)
      return zh ? "当前子会话不支持委派" : "Delegation is unavailable";
    if (command.kind === "mode") {
      if (!modeEnabled || !native)
        return zh ? "仅支持 Synax 原生主会话" : "Requires a primary session";
      if (command.mode === mode)
        return zh ? "当前模式" : "Current mode";
    }
    if (command.kind === "quick" && !onQuickActionAttach)
      return zh ? "当前不可用" : "Unavailable";
    if (command.id === "side" && !sessionId)
      return zh ? "发送后可用" : "After first message";
    return undefined;
  };

  const compactPercent =
    contextUsage && contextUsage.limit !== null && contextUsage.limit > 0
      ? Math.min(
          100,
          Math.round((contextUsage.total / contextUsage.limit) * 100),
        )
      : undefined;

  const entries: Entry[] = [];
  if (query?.reference) {
    for (const reference of options) {
      const added = references.some(
        (item) => item.kind === reference.kind && item.id === reference.id,
      );
      entries.push({
        reference,
        row: {
          id: `${reference.kind}:${reference.id}`,
          token: `/${reference.kind}`,
          title: reference.label ?? reference.id,
          description:
            reference.kind === "subagent"
              ? reference.description ?? ""
              : reference.label && reference.label !== reference.id
                ? reference.id
                : reference.description ?? "",
          icon: reference.kind,
          disabledReason: added ? (zh ? "已添加" : "Added") : undefined,
        },
      });
    }
  } else if (query) {
    for (const command of searchSlashCommands(commands, query.search)) {
      const reason = unavailable(command);
      let description = slashDescription(command, locale);
      if (!reason && command.kind === "compact" && compactPercent !== undefined)
        description += `（${compactPercent}%）`;
      entries.push({
        command,
        row: {
          id: command.id,
          token: command.token,
          title: slashTitle(command, locale),
          description,
          icon: command.icon,
          disabledReason: reason,
        },
      });
    }
  }

  const replaceQuery = (replacement: string, keepOpen = false) => {
    if (!query) return;
    const value =
      content.slice(0, query.start) + replacement + content.slice(query.end);
    const cursor = query.start + replacement.length;
    setContent(value);
    if (keepOpen) applyQuery(findSlashQuery(value, cursor));
    else closeQuery();
    setActive(0);
    requestAnimationFrame(() => {
      inputRef.current?.focus();
      inputRef.current?.setSelectionRange(cursor, cursor);
    });
  };

  const runCompact = async () => {
    if (!sessionId || !native || compactDisabled || compactRunning) return;
    setCompactActive(true);
    setError("");
    if (useAgentSessionStore.getState().selectedSessionId === sessionId)
      useAgentSessionStore.setState({
        contextCompactionNotice: { status: "running" },
      });
    try {
      await agentRuntimeApi.compactContext(sessionId, model);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const store = useAgentSessionStore.getState();
      if (
        store.selectedSessionId === sessionId &&
        !["completed", "failed"].includes(
          store.contextCompactionNotice?.status ?? "",
        )
      )
        useAgentSessionStore.setState({
          contextCompactionNotice: { status: "failed", error: message },
        });
    }
  };

  const addReference = (reference: TurnReferenceOption) => {
    if (references.length >= MAX_COMPOSER_REFERENCES) {
      setError(zh ? "最多添加 20 个引用" : "Up to 20 references");
      replaceQuery("");
      return;
    }
    if (
      references.some(
        (item) => item.kind === reference.kind && item.id === reference.id,
      )
    ) {
      replaceQuery("");
      return;
    }
    setReferences([
      ...references,
      { kind: reference.kind, id: reference.id, label: reference.label },
    ]);
    replaceQuery("");
  };

  const select = async (index: number) => {
    const entry = entries[index];
    if (!entry || entry.row.disabledReason || disabled) return;
    if (entry.reference) {
      addReference(entry.reference);
      return;
    }
    const command = entry.command;
    if (!command) return;
    switch (command.kind) {
      case "compact":
        replaceQuery("");
        void runCompact();
        break;
      case "reference":
        replaceQuery(`${command.token} `, true);
        break;
      case "mode":
        if (!command.mode) return;
        try {
          await onModeChange(command.mode);
          replaceQuery("");
        } catch (err) {
          setError(err instanceof Error ? err.message : String(err));
        }
        break;
      case "quick": {
        const action = quickActions?.find(
          (item) => item.id === command.quickActionId,
        );
        if (!action || !onQuickActionAttach) return;
        replaceQuery("");
        onQuickActionAttach(action);
        break;
      }
      case "session":
        if (command.id === "attach") {
          replaceQuery("");
          fileInputRef.current?.click();
        } else if (command.id === "side") {
          replaceQuery("");
          onOpenSideChat?.();
        }
        break;
    }
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (
      !query ||
      disabled ||
      event.nativeEvent.isComposing ||
      event.keyCode === 229
    )
      return false;
    if (event.key === "Escape") {
      event.preventDefault();
      closeQuery();
      return true;
    }
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      setActive(
        (index) =>
          (index +
            (event.key === "ArrowDown" ? 1 : -1) +
            Math.max(entries.length, 1)) %
          Math.max(entries.length, 1),
      );
      return true;
    }
    if (event.key === "Home") {
      event.preventDefault();
      setActive(0);
      return true;
    }
    if (event.key === "End") {
      event.preventDefault();
      setActive(Math.max(entries.length - 1, 0));
      return true;
    }
    if (event.key === "Enter" || event.key === "Tab") {
      event.preventDefault();
      if (!loading)
        void select(Math.min(active, Math.max(entries.length - 1, 0)));
      return true;
    }
    return false;
  };

  const header = (
    <>
      {compactActive && compactionNotice && (
        <span ref={attachCompactLive} style={{ display: "contents" }}>
          <ComposerCommandStatus
            notice={compactionNotice}
            onDismiss={() => setCompactActive(false)}
            onRetry={() => void runCompact()}
          />
        </span>
      )}
      {references.length > 0 && (
        <div
          className="session-reference-tags"
          aria-label={zh ? "本条消息引用" : "References for this message"}
        >
          {references.map((ref) => {
            const Icon = turnReferenceIcon(ref.kind);
            return (
              <span
                key={`${ref.kind}:${ref.id}`}
                className="session-reference-tag"
                data-kind={ref.kind}
                title={ref.id}
              >
                <Icon size={12} />
                <span>
                  {turnReferenceKindLabel(ref.kind, zh)} · {ref.label ?? ref.id}
                </span>
                <button
                  type="button"
                  disabled={disabled}
                  aria-label={`${zh ? "移除" : "Remove"} ${ref.label ?? ref.id}`}
                  onClick={() =>
                    setReferences(references.filter((item) => item !== ref))
                  }
                >
                  <X size={12} />
                </button>
              </span>
            );
          })}
        </div>
      )}
    </>
  );

  const trigger = (
    <>
      <ComposerContextPicker
        key={`${projectId}:${sessionId ?? "draft"}:${backendId}`}
        projectId={projectId}
        sessionId={sessionId}
        backendId={backendId}
        references={references}
        onChange={setReferences}
        disabled={disabled}
        allowSubagents={allowSubagents}
        onOpenChange={setContextOpen}
        onOpen={closeQuery}
        onAttachFiles={onAttachFiles}
        onOpenSideChat={onOpenSideChat}
        mode={native ? mode : undefined}
        modePending={native ? pendingMode : null}
        modeDeferred={native && (Boolean(pendingMode) || modeSwitchDeferred)}
        modeDisabled={!modeEnabled}
        onModeChange={(value) => {
          void onModeChange(value).catch((err) => setError(String(err)));
        }}
      />
      {onAttachFiles && (
        <input
          ref={fileInputRef}
          type="file"
          multiple
          hidden
          disabled={disabled}
          onChange={(event) => {
            const files = Array.from(event.target.files ?? []);
            event.target.value = "";
            if (!disabled && files.length) onAttachFiles(files);
          }}
        />
      )}
    </>
  );

  const menu =
    query &&
    !disabled &&
    createPortal(
      <div ref={attachMenuLifecycle} style={{ display: "contents" }}>
        <div ref={attachMenuLayout} style={{ display: "contents" }}>
          <ComposerSlashMenu
            listId={listId}
            rows={entries.map((entry) => entry.row)}
            activeIndex={Math.min(active, Math.max(entries.length - 1, 0))}
            loading={loading}
            error={error ? composerErrorText(error, locale) : undefined}
            emptyLabel={
              query.reference
                ? zh
                  ? "没有匹配项"
                  : "No matches"
                : zh
                  ? "没有匹配项 · 回车按普通消息保留"
                  : "No matches · Enter keeps it as text"
            }
            ariaLabel={zh ? "斜杠命令" : "Slash commands"}
            style={menuPosition}
            menuRef={menuRef}
            onHover={setActive}
            onSelect={(index) => void select(index)}
          />
        </div>
      </div>,
      document.body,
    );

  return {
    overlayOpen: contextOpen || Boolean(query),
    inputRef,
    onInput: (value: string, cursor: number) => {
      if (disabled) return;
      const next = findSlashQuery(value, cursor);
      applyQuery(next);
      if (next?.search !== query?.search) {
        setActive(0);
        setError("");
      }
    },
    onKeyDown,
    header,
    trigger,
    handlesAttachments: Boolean(onAttachFiles),
    menu,
    open: Boolean(query) && !disabled,
    listId,
    activeId: entries.length
      ? `${listId}-${Math.min(active, entries.length - 1)}`
      : undefined,
  };
}
