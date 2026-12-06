import {
  useCallback,
  useId,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { matchPath, useLocation, useNavigate } from "react-router-dom";
import {
  ChevronDown,
  FileText,
  MessageSquare,
  Search,
  X,
} from "@/shared/ui/icons";
import { AlignLeft, Settings2 } from "lucide-react";
import { configApi } from "../../adapters/transport/config";
import type { AgentSession } from "../../adapters/transport/agentRuntime";
import type {
  WorkspaceFileMatch,
  WorkspaceNameMatch,
} from "../../adapters/transport/workspaceSearch";
import { useLocale } from "../../shared/hooks/useLocale";
import { createFrameCoalescer, listen } from "../../shared/core/dom";
import { useNotificationStore } from "../../shared/state/notificationStore";
import { useShellStore } from "../../shared/state/shellStore";
import { DialogOverlay } from "../../shared/ui/DialogOverlay";
import { useDialogFocus } from "../../shared/ui/directory-picker/useDialogFocus";
import { SearchHighlight } from "../../shared/ui/SearchHighlight";
import { useAgentSessionStore } from "../agent-workspace/state/agentSessionStore";
import { isWorkflowSession } from "../agent-workspace/sessionBuckets";
import { sessionPath, workflowSessionPath } from "../agent-workspace/sessionRoutes";
import { getSessionDisplayTitle } from "../agent-workspace/useSessionDisplayTitle";
import {
  searchSettings,
  settingsSectionPath,
  type SettingsSearchHit,
} from "../settings/settingsSearchIndex";
import { subscribeGlobalSearch } from "./globalSearchEvents";
import { useSessionSearch } from "../agent-workspace/useSessionSearch";
import { allocateVisibleCounts } from "./groupBudget";
import { useWorkspaceFileSearch } from "./useWorkspaceFileSearch";
import "./globalSearch.css";










type GroupId = "sessions" | "files" | "contents" | "settings";

interface PaletteItem {
  key: string;
  kind: "session" | "file" | "settings" | "action";
  title: ReactNode;
  
  chip?: ReactNode;
  subtitle?: ReactNode;
  preview?: ReactNode;
  
  meta?: string;
  
  quote?: boolean;
  onOpen: () => void;
}

interface PaletteGroup {
  id: GroupId;
  label: string;
  icon: ReactNode;
  items: PaletteItem[];
  
  total: number;
}

export function GlobalSearch() {
  const location = useLocation();
  const currentProjectId = useShellStore((state) => state.currentProjectId);
  const projectId =
    matchPath("/projects/:projectId/*", location.pathname)?.params.projectId ??
    currentProjectId ??
    "";
  const [open, setOpen] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const close = useCallback(() => setOpen(false), []);
  const openSearch = useCallback(() => {
    setOpen(true);
    inputRef.current?.focus();
    inputRef.current?.select();
  }, []);
  
  
  
  const locationKey = location.key;
  const [openLocationKey, setOpenLocationKey] = useState(locationKey);
  if (openLocationKey !== locationKey) {
    setOpenLocationKey(locationKey);
    if (open) setOpen(false);
  }
  




  const bindSearchCommands = useCallback(
    (node: HTMLSpanElement | null) => {
      if (!node) return;
      const onKeyDown = (event: KeyboardEvent) => {
        if (
          !(event.metaKey || event.ctrlKey) ||
          event.altKey ||
          event.shiftKey ||
          event.key.toLowerCase() !== "f" ||
          event.isComposing
        )
          return;
        event.preventDefault();
        
        event.stopPropagation();
        openSearch();
      };
      const cleanups = [
        listen(document, "menu:search-sessions", openSearch),
        subscribeGlobalSearch(openSearch),
        listen(window, "keydown", onKeyDown, { capture: true }),
      ];
      return () => {
        for (const cleanup of cleanups) cleanup?.();
      };
    },
    [openSearch],
  );
  return (
    <>
      <span ref={bindSearchCommands} hidden />
      {open ? (
        <SearchDialog
          key={projectId}
          projectId={projectId}
          inputRef={inputRef}
          onClose={close}
        />
      ) : null}
    </>
  );
}

function SearchDialog({
  projectId,
  inputRef,
  onClose,
}: {
  projectId: string;
  inputRef: React.RefObject<HTMLInputElement | null>;
  onClose: () => void;
}) {
  const { locale } = useLocale();
  const zh = locale === "zh";
  const navigate = useNavigate();
  const projectName = useShellStore(
    (state) => state.projects.find((project) => project.id === projectId)?.name,
  );
  const [query, setQuery] = useState("");
  
  const [activeKey, setActiveKey] = useState<string | null>(null);
  const [expandedGroups, setExpandedGroups] = useState<ReadonlySet<GroupId>>(
    () => new Set(),
  );
  
  const lastIndexRef = useRef(0);
  const sessionSearch = useSessionSearch(projectId, query);
  const fileSearch = useWorkspaceFileSearch(projectId, query);
  const settingsHits = useMemo(
    () => searchSettings(query, { locale, projectId: projectId || null, limit: 6 }),
    [query, locale, projectId],
  );
  const dialogRef = useDialogFocus(onClose);
  const id = useId();

  const openSession = useCallback(
    (session: AgentSession) => {
      useAgentSessionStore.getState().markSessionRead(session.id);
      navigate(
        isWorkflowSession(session)
          ? workflowSessionPath(session.projectId, session.id)
          : sessionPath(session.projectId, session.id),
      );
      onClose();
    },
    [navigate, onClose],
  );

  const openFile = useCallback(
    async (hit: WorkspaceFileMatch) => {
      onClose();
      try {
        await configApi.openFile(hit.absolutePath, hit.line);
      } catch (error) {
        useNotificationStore.getState().push({
          type: "error",
          message: `${zh ? "无法打开" : "Could not open"} ${hit.path}`,
          ...(error instanceof Error ? { detail: error.message } : {}),
        });
      }
    },
    [onClose, zh],
  );

  
  const openPath = useCallback(
    async (hit: WorkspaceNameMatch) => {
      onClose();
      try {
        await configApi.openFile(hit.absolutePath);
      } catch (error) {
        useNotificationStore.getState().push({
          type: "error",
          message: `${zh ? "无法打开" : "Could not open"} ${hit.path}`,
          ...(error instanceof Error ? { detail: error.message } : {}),
        });
      }
    },
    [onClose, zh],
  );

  const openSettings = useCallback(
    (hit: SettingsSearchHit) => {
      navigate(settingsSectionPath(hit.entry, projectId || null));
      onClose();
    },
    [navigate, onClose, projectId],
  );

  const groups = useMemo<PaletteGroup[]>(() => {
    const highlight = (text: string, terms?: readonly string[]) => (
      <SearchHighlight text={text} query={query} terms={terms} />
    );
    const sessionItems = sessionSearch.items.map((item) => ({
      key: `session:${item.session.id}`,
      kind: "session" as const,
      title: highlight(
        getSessionDisplayTitle(item.session, "", locale),
        sessionSearch.terms,
      ),
      preview: highlight(item.snippet, sessionSearch.terms),
      onOpen: () => openSession(item.session),
    }));
    const splitPath = (value: string) => {
      const name = value.split("/").pop() ?? value;
      return {
        name,
        directory: value.slice(0, Math.max(0, value.length - name.length - 1)),
      };
    };
    const nameItems = fileSearch.names.items.map((hit) => {
      const { name, directory } = splitPath(hit.path);
      return {
        key: `file:${hit.path}`,
        kind: "file" as const,
        title: highlight(name),
        ...(directory ? { subtitle: highlight(directory) } : {}),
        onOpen: () => void openPath(hit),
      };
    });
    const contentItems = fileSearch.contents.items.map((hit) => {
      const { name, directory } = splitPath(hit.path);
      return {
        key: `file:${hit.path}:${hit.line}`,
        kind: "file" as const,
        title: highlight(name),
        meta: `:${hit.line}`,
        ...(directory ? { subtitle: highlight(directory) } : {}),
        preview: highlight(hit.preview),
        quote: true,
        onOpen: () => void openFile(hit),
      };
    });
    const settingsItems = settingsHits.map((hit) => ({
      key: `settings:${hit.entry.id}`,
      kind: "settings" as const,
      title: highlight(hit.title),
      chip: hit.subtitle,
      ...(hit.matchedKeyword ? { subtitle: highlight(hit.matchedKeyword) } : {}),
      onOpen: () => openSettings(hit),
    }));
    const all: Array<Omit<PaletteGroup, "total">> = [
      {
        id: "sessions",
        label: zh ? "会话" : "Conversations",
        icon: <MessageSquare size={13} aria-hidden="true" />,
        items: sessionItems,
      },
      {
        id: "files",
        label: zh ? "文件" : "Files",
        icon: <FileText size={13} aria-hidden="true" />,
        items: nameItems,
      },
      {
        id: "contents",
        label: zh ? "内容" : "Contents",
        icon: <AlignLeft size={13} aria-hidden="true" />,
        items: contentItems,
      },
      {
        id: "settings",
        label: zh ? "设置" : "Settings",
        icon: <Settings2 size={13} aria-hidden="true" />,
        items: settingsItems,
      },
    ];
    const filled = all.filter((group) => group.items.length > 0);
    const caps = allocateVisibleCounts(filled.map((group) => group.items.length));
    return filled.map((group, index) => {
      const expanded = expandedGroups.has(group.id);
      const cap = expanded ? group.items.length : caps[index];
      const visible = group.items.slice(0, cap);
      const extras: PaletteItem[] = [];
      if (!expanded && group.items.length > cap) {
        extras.push({
          key: `${group.id}:more`,
          title: zh
            ? `显示全部 ${group.items.length} 条`
            : `Show all ${group.items.length}`,
          kind: "action" as const,
          onOpen: () =>
            setExpandedGroups((previous) => new Set(previous).add(group.id)),
        });
      }
      
      if (
        group.id === "sessions" &&
        expanded &&
        sessionSearch.hasMore &&
        !sessionSearch.loading
      ) {
        extras.push({
          key: "sessions:load-more",
          title: zh ? "加载更多会话" : "Load more conversations",
          kind: "action" as const,
          onOpen: () => void sessionSearch.loadMore(),
        });
      }
      return {
        ...group,
        total: group.items.length,
        items: [...visible, ...extras],
      };
    });
  }, [
    expandedGroups,
    fileSearch.contents.items,
    fileSearch.names.items,
    locale,
    openFile,
    openPath,
    openSession,
    openSettings,
    query,
    sessionSearch.hasMore,
    sessionSearch.items,
    sessionSearch.loadMore,
    sessionSearch.loading,
    sessionSearch.terms,
    settingsHits,
    zh,
  ]);

  const { indexedGroups, flatItems } = useMemo(() => {
    let start = 0;
    const indexed = groups.map((group) => {
      const entry = { ...group, start };
      start += group.items.length;
      return entry;
    });
    return { indexedGroups: indexed, flatItems: groups.flatMap((g) => g.items) };
  }, [groups]);

  const selectedIndex = useMemo(() => {
    if (!flatItems.length) return -1;
    if (activeKey) {
      const index = flatItems.findIndex((item) => item.key === activeKey);
      if (index >= 0) return index;
    }
    
    
    
    return Math.min(lastIndexRef.current, flatItems.length - 1);
  }, [activeKey, flatItems]);

  const loading = sessionSearch.loading || fileSearch.loading;
  const error = sessionSearch.error ?? fileSearch.error;
  const retry = () => {
    sessionSearch.refresh();
    fileSearch.refresh();
  };

  return (
    <DialogOverlay
      className="global-search-overlay"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        ref={dialogRef}
        className="dialog-content global-search"
        role="dialog"
        aria-modal="true"
        aria-labelledby={`${id}-title`}
      >
        <div className="global-search-heading">
          <div>
            <h2 id={`${id}-title`}>{zh ? "搜索" : "Search"}</h2>
            <p>{projectName || (zh ? "当前工作区" : "Current workspace")}</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={zh ? "关闭搜索" : "Close search"}
          >
            <X size={18} />
          </button>
        </div>
        <div className="global-search-input">
          <Search size={19} aria-hidden="true" />
          <input
            ref={inputRef}
            data-dialog-autofocus
            role="combobox"
            aria-label={
              zh
                ? "搜索会话、文件与设置"
                : "Search conversations, files and settings"
            }
            aria-expanded="true"
            aria-autocomplete="list"
            aria-controls={`${id}-results`}
            aria-activedescendant={
              selectedIndex >= 0 ? `${id}-option-${selectedIndex}` : undefined
            }
            placeholder={
              zh
                ? "搜索会话、文件与设置…"
                : "Search conversations, files and settings…"
            }
            value={query}
            maxLength={256}
            onChange={(event) => {
              setQuery(event.target.value);
              setActiveKey(null);
              setExpandedGroups(new Set());
              lastIndexRef.current = 0;
            }}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing || event.keyCode === 229)
                return;
              if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                event.preventDefault();
                if (!flatItems.length) return;
                const delta = event.key === "ArrowDown" ? 1 : -1;
                const base = selectedIndex >= 0 ? selectedIndex : 0;
                const next =
                  (base + delta + flatItems.length) % flatItems.length;
                lastIndexRef.current = next;
                setActiveKey(flatItems[next].key);
              } else if (event.key === "Enter") {
                event.preventDefault();
                flatItems[selectedIndex]?.onOpen();
              }
            }}
          />
          <kbd>Esc</kbd>
        </div>
        <div className="global-search-results">
          <div
            id={`${id}-results`}
            role="listbox"
            aria-label={zh ? "全局搜索结果" : "Global search results"}
            aria-busy={loading}
            ref={(node) => {
              if (!node) return;
              
              
              
              const scroll = createFrameCoalescer(() => {
                node
                  .querySelector<HTMLElement>('[aria-selected="true"]')
                  ?.scrollIntoView?.({ block: "nearest" });
              });
              scroll.schedule();
              return () => scroll.cancel();
            }}
          >
            {indexedGroups.map((group) => (
              <div
                key={group.id}
                role="group"
                aria-label={group.label}
                className="global-search-group"
              >
                <div className="global-search-group-head" aria-hidden="true">
                  {group.icon}
                  <span className="global-search-group-label">
                    {group.label}
                  </span>
                  <span className="global-search-group-count">
                    {group.total}
                  </span>
                  <span className="global-search-group-rule" />
                </div>
                {group.items.map((item, offset) => {
                  const index = group.start + offset;
                  return (
                    <div
                      key={item.key}
                      id={`${id}-option-${index}`}
                      role="option"
                      aria-selected={selectedIndex === index}
                      className={`global-search-result global-search-result--${item.kind}`}
                      onMouseMove={() => {
                        lastIndexRef.current = index;
                        setActiveKey(item.key);
                      }}
                      onMouseDown={(event) => event.preventDefault()}
                      onClick={item.onOpen}
                    >
                      {item.kind === "action" ? (
                        <>
                          <span className="global-search-action-label">
                            {item.title}
                          </span>
                          <ChevronDown size={14} aria-hidden="true" />
                        </>
                      ) : (
                        <div className="global-search-result-main">
                          <div className="global-search-result-title">
                            <span className="global-search-result-name">
                              {item.title}
                            </span>
                            {item.chip ? (
                              <span className="global-search-chip">
                                {item.chip}
                              </span>
                            ) : null}
                            {item.meta ? (
                              <span className="global-search-result-meta">
                                {item.meta}
                              </span>
                            ) : null}
                          </div>
                          {item.subtitle ? (
                            <div className="global-search-result-subtitle">
                              {item.subtitle}
                            </div>
                          ) : null}
                          {item.preview ? (
                            item.quote ? (
                              <p className="global-search-result-quote">
                                {item.preview}
                              </p>
                            ) : (
                              <p className="global-search-result-preview">
                                {item.preview}
                              </p>
                            )
                          ) : null}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            ))}
          </div>
          {!projectId ? (
            <p className="global-search-status">
              {zh
                ? "请先打开一个工作区，再搜索会话与文件"
                : "Open a workspace to search conversations and files"}
            </p>
          ) : !query.trim() ? (
            <p className="global-search-status">
              {zh
                ? "输入关键词，搜索会话、文件与设置"
                : "Type to search conversations, files and settings"}
            </p>
          ) : groups.length === 0 && loading ? (
            <p role="status" className="global-search-status">
              {zh ? "正在搜索…" : "Searching…"}
            </p>
          ) : groups.length === 0 && !error ? (
            <p role="status" className="global-search-status">
              {zh ? "没有找到匹配结果" : "No matching results"}
            </p>
          ) : null}
          {error && (
            <div
              data-error-toast="off"
              role="alert"
              className="global-search-status"
            >
              <p>{error}</p>
              <button type="button" onClick={retry}>
                {zh ? "重试" : "Retry"}
              </button>
            </div>
          )}
        </div>
        <div className="global-search-footer">
          <span>
            <kbd>↑</kbd> <kbd>↓</kbd> {zh ? "选择" : "Select"}
          </span>
          <span>
            <kbd>↵</kbd> {zh ? "打开" : "Open"}
          </span>
          <span>
            <kbd>Esc</kbd> {zh ? "关闭" : "Close"}
          </span>
        </div>
      </div>
    </DialogOverlay>
  );
}
