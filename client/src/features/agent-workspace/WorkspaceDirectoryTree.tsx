import { ChevronRight, Folder, FolderOpen } from "@/shared/ui/icons";
import { useCallback, useMemo, useRef, useState, type ReactNode } from "react";
import { projectApi, type ProjectWorkspaceRoot, type WorkspaceTreeEntry, type WorkspaceTreeListing } from "../../adapters/transport/project";
import { agentRuntimeApi } from "../../adapters/transport/agentRuntime";
import { configApi } from "../../adapters/transport/config";
import { useLocale } from "../../shared/hooks/useLocale";
import { listen } from "../../shared/core/dom";
import { onWorkspaceProjectsChanged } from "../workspace/workspaceProjectEvents";
import { acquirePoller } from "../../shared/core/scheduler";
import { handleError } from "../../shared/lib/errors";
import { useNotificationStore } from "../../shared/state/notificationStore";
import { Button } from "../../shared/ui/ui/Button";
import { useOptionalContextMenu } from "../../shared/ui/context-menu/ContextMenuProvider";
import { useAgentSessionStore } from "./state/agentSessionStore";
import { openWorkspaceFile, useSessionWorkspaceStore } from "./state/sessionWorkspaceStore";
import { attachComposerReference } from "./state/sessionComposerDraftStore";
import { FileTypeIcon } from "./FileTypeIcon";
import { useWorkspaceGit } from "./workspaceGitStore";
import { indexWorkspaceGitCounts, WorkspaceGitCountBadges } from "./workspaceGitCountBadges";
import { absoluteWorkspacePath, fileContextEntries } from "./workspaceContextMenus";
import { LoadingIcon } from "@/shared/ui/ui/LoadingIcon";

const keyOf = (rootId: string, path: string) => JSON.stringify([rootId, path]);
const normalizeChangePath = (path: string) => path.split("\\").join("/").replace(/^\.\//, "").replace(/\/+$/, "");


function relativeToPrimary(primaryPath: string, targetPath: string): string {
  const from = primaryPath.split("\\").join("/").split("/").filter(Boolean);
  const to = targetPath.split("\\").join("/").split("/").filter(Boolean);
  let shared = 0;
  while (shared < from.length && shared < to.length && from[shared] === to[shared]) shared++;
  return [...Array(from.length - shared).fill(".."), ...to.slice(shared)].join("/");
}

const MAX_TREE_PAGES = 50;

interface Level { page?: WorkspaceTreeListing; loading?: boolean; error?: string }

export function WorkspaceDirectoryTree({ projectId }: { projectId: string }) {
  const session = useAgentSessionStore((s) =>
    s.sessions.find((item) => item.id === s.selectedSessionId && item.projectId === projectId));
  const sessionId = useAgentSessionStore((s) => {
    const selected = s.selectedSessionId;
    if (!selected) return undefined;
    
    const owner = s.sessions.find((item) => item.id === selected)?.projectId ?? s.projectId;
    return !owner || owner === projectId ? selected : undefined;
  });
  const bindingRevision = (session?.sessionMetadata?.backend as { workspaceBindingRevision?: number } | undefined)?.workspaceBindingRevision ?? 0;
  
  const [bindingVersion, setBindingVersion] = useState(0);
  const reset = useCallback(() => setBindingVersion(value => value + 1), []);
  return <DirectoryTree key={`${projectId}:${sessionId ?? ""}:${bindingVersion}:${bindingRevision}`}
    projectId={projectId} sessionId={sessionId} onWorkspaceRefresh={reset} />;
}

function DirectoryTree({ projectId, sessionId, onWorkspaceRefresh }: {
  projectId: string;
  sessionId?: string;
  onWorkspaceRefresh: () => void;
}) {
  const { locale, t } = useLocale();
  const [roots, setRoots] = useState<ProjectWorkspaceRoot[] | null>(null);
  const [rootError, setRootError] = useState<string>();
  const [expanded, setExpanded] = useState(new Set<string>());
  const [levels, setLevels] = useState(new Map<string, Level>());
  const pages = useRef(new Map<string, Level>());
  const requests = useRef(new Map<string, AbortController>());
  const mounted = useRef(true);
  const revisions = useRef(new Map<string, number>());
  
  
  const rootsRef = useRef<ProjectWorkspaceRoot[] | null>(roots);
  const expandedRef = useRef(expanded);
  const { snapshot: gitSnapshot } = useWorkspaceGit(projectId, sessionId);
  const changeCountsByRoot = useMemo(
    () => new Map((gitSnapshot?.repositories ?? []).filter(repository => repository.status === 'ready').map(repository => [repository.rootId, {
      workspacePath: repository.workspacePath, directories: indexWorkspaceGitCounts(repository.changedFiles),
    }])),
    [gitSnapshot?.repositories],
  );
  
  const changedFilesByRoot = useMemo(
    () => new Map((gitSnapshot?.repositories ?? []).filter(repository => repository.status === 'ready').map(repository => [
      repository.rootId,
      new Map(repository.changedFiles.map(file => [normalizeChangePath(file.path), file.status ?? (file.untracked ? "untracked" : "unknown")])),
    ])),
    [gitSnapshot?.repositories],
  );

  const update = useCallback((key: string, value: Level) => {
    if (!mounted.current) return;
    pages.current.set(key, value);
    setLevels(new Map(pages.current));
  }, []);

  
  const readAll = useCallback(async (root: ProjectWorkspaceRoot, path: string, signal: AbortSignal): Promise<WorkspaceTreeListing> => {
    let attempt = 0;
    for (;;) {
      try {
        const entries: WorkspaceTreeEntry[] = [];
        const seen = new Set<string>();
        let cursor: string | undefined;
        let last: WorkspaceTreeListing | null = null;
        for (let page = 0; page < MAX_TREE_PAGES; page++) {
          const listing = await projectApi.listWorkspaceTree(projectId, {
            rootId: root.id, path, sessionId, showHidden: true, showIgnored: true,
            limit: 1000, signal, cursor,
          });
          last = listing;
          for (const entry of listing.entries) {
            if (seen.has(entry.path)) continue;
            seen.add(entry.path);
            entries.push(entry);
          }
          if (!listing.nextCursor) return { ...listing, entries, nextCursor: null, truncated: false };
          cursor = listing.nextCursor;
        }
        return { ...last!, entries, nextCursor: null, truncated: true };
      } catch (error) {
        
        if (attempt++ === 0 && (error as { status?: number }).status === 409) continue;
        throw error;
      }
    }
  }, [projectId, sessionId]);

  const load = useCallback(async (root: ProjectWorkspaceRoot, path: string, silent = false) => {
    const key = keyOf(root.id, path);
    if (requests.current.has(key) || root.status !== "available") return;
    const previous = pages.current.get(key)?.page;
    if (!silent && previous) return;
    const controller = new AbortController();
    requests.current.set(key, controller);
    if (!silent) update(key, { page: previous, loading: true });
    try {
      const listing = await readAll(root, path, controller.signal);
      if (controller.signal.aborted) return;
      if (silent && previous && listing.revision === previous.revision &&
          JSON.stringify(listing.entries) === JSON.stringify(previous.entries)) return;
      update(key, { page: listing });
    } catch (error) {
      if (!controller.signal.aborted) update(key, { page: previous, error: String(error) });
    } finally { requests.current.delete(key); }
  }, [readAll, update]);

  
  const refreshVisible = useCallback(async () => {
    const currentRoots = rootsRef.current;
    if (!currentRoots) return;
    const expandedNow = expandedRef.current;
    for (const root of currentRoots) {
      if (root.status !== "available") continue;
      for (const key of expandedNow) {
        const [id, path] = JSON.parse(key) as [string, string];
        if (id !== root.id) continue;
        const ancestors = path.split("/").slice(0, -1);
        const visible = ancestors.every((_, index) => expandedNow.has(keyOf(id, ancestors.slice(0, index + 1).join("/"))));
        if (visible) await load(root, path, true);
      }
    }
  }, [load]);

  





  const attachPanel = useCallback((node: HTMLElement | null) => {
    if (!node) return undefined;
    mounted.current = true;
    let cancelled = false;
    void projectApi.getWorkspace(projectId, sessionId).then(({ roots: next }) => {
      if (cancelled) return;
      rootsRef.current = next;
      setRoots(next);
      const initiallyExpanded = new Set(next.filter(root => root.status === "available").map(root => keyOf(root.id, "")));
      expandedRef.current = initiallyExpanded;
      setExpanded(initiallyExpanded);
      
      void (async () => {
        for (const root of next) { if (cancelled) return; await load(root, ""); }
      })();
    }).catch(error => { if (!cancelled) setRootError(String(error)); });

    const offRefresh = listen(document, "workspace:refresh", (event) => {
      const detail = (event as CustomEvent<{ sessionId: string }>).detail;
      if (detail?.sessionId === (sessionId ?? null)) onWorkspaceRefresh();
    });
    const offTreeRefresh = listen(document, "workspace:tree-refresh", (event) => {
      const detail = (event as CustomEvent<{ projectId?: string }>).detail;
      if (detail?.projectId === projectId) void refreshVisible();
    });

    
    
    const offProjectsChanged = onWorkspaceProjectsChanged(({ workspaceId }) => {
      if (workspaceId === projectId) onWorkspaceRefresh();
    });

    let running = false;
    let ticks = 0;
    const refresh = async () => {
      if (cancelled || running || document.hidden) return;
      running = true;
      try {
        const currentRoots = rootsRef.current;
        if (!currentRoots) return;
        for (const root of currentRoots) {
          const expandedNow = expandedRef.current;
          if (cancelled || root.status !== "available" || !expandedNow.has(keyOf(root.id, ""))) continue;
          try {
            const status = await projectApi.workspaceTreeStatus(projectId, root.id, sessionId);
            if (cancelled) return;
            const previous = revisions.current.get(root.id);
            revisions.current.set(root.id, status.revision);
            
            if (previous === status.revision && ticks % 15 !== 0) continue;
            for (const key of expandedNow) {
              const [id, path] = JSON.parse(key) as [string, string];
              const ancestors = path.split("/").slice(0, -1);
              const visible = ancestors.every((_, index) => expandedNow.has(keyOf(id, ancestors.slice(0, index + 1).join("/"))));
              if (id === root.id && visible && !cancelled) await load(root, path, true);
            }
          } catch {  }
        }
      } finally { running = false; ticks++; }
    };
    
    
    const releasePoller = acquirePoller(
      `workspace-tree:${projectId}:${sessionId ?? ""}`,
      2000,
      () => void refresh(),
      { onResume: () => void refresh() },
    );

    return () => {
      cancelled = true;
      mounted.current = false;
      offRefresh?.();
      offTreeRefresh?.();
      offProjectsChanged();
      releasePoller();
      for (const request of requests.current.values()) request.abort();
      requests.current.clear();
    };
  }, [projectId, sessionId, load, onWorkspaceRefresh, refreshVisible]);

  const toggle = (root: ProjectWorkspaceRoot, path: string) => {
    const key = keyOf(root.id, path);
    const current = expandedRef.current;
    const opening = !current.has(key);
    const next = new Set(current);
    if (opening) next.add(key); else next.delete(key);
    expandedRef.current = next;
    setExpanded(next);
    if (opening) void load(root, path, true);
  };

  const openFile = (root: ProjectWorkspaceRoot, entry: WorkspaceTreeEntry) => {
    if (sessionId) {
      openWorkspaceFile(sessionId, entry.path, null, root.id, root.name);
      return;
    }
    
    const location = root.location;
    void configApi
      .openFile(absoluteWorkspacePath(location?.path ?? root.path, entry.path), undefined, location)
      .catch(handleError);
  };

  const attachFile = (root: ProjectWorkspaceRoot, entry: WorkspaceTreeEntry) => {
    if (!sessionId) return;
    const base = roots?.[0];
    const id = !base || root.id === base.id
      ? entry.path
      : relativeToPrimary(base.path, `${root.path.split("\\").join("/").replace(/\/+$/, "")}/${entry.path}`);
    const result = attachComposerReference(projectId, sessionId, {
      kind: "file",
      id,
      label: !base || root.id === base.id ? entry.name : `${root.name} / ${entry.name}`,
    });
    const message = result === "added"
      ? t("workspaceDirectoryTreeAttached")
      : result === "duplicate"
        ? t("workspaceDirectoryTreeAlreadyAttached")
        : t("workspaceDirectoryTreeAttachLimit");
    useNotificationStore.getState().push({
      type: result === "added" ? "success" : result === "limit" ? "warning" : "info",
      message,
      duration: 2200,
    });
  };

  const handleRenamed = (root: ProjectWorkspaceRoot, previousPath: string, nextPath: string) => {
    const parentPath = previousPath.includes("/") ? previousPath.slice(0, previousPath.lastIndexOf("/")) : "";
    const key = keyOf(root.id, parentPath);
    const current = pages.current.get(key);
    if (current?.page) {
      const nextName = nextPath.split("/").pop() ?? nextPath;
      update(key, {
        page: {
          ...current.page,
          entries: current.page.entries.map(entry =>
            entry.path === previousPath ? { ...entry, name: nextName, path: nextPath } : entry),
        },
      });
    }
    useSessionWorkspaceStore.getState().renameFileTabs(sessionId ?? "", root.id, previousPath, nextPath);
    
  };

  const directory = (root: ProjectWorkspaceRoot, path: string, name: string, depth: number, ignored = false): ReactNode => {
    const key = keyOf(root.id, path);
    const open = expanded.has(key);
    const missing = !path && root.status !== "available";
    const git = changeCountsByRoot.get(root.id);
    const rootPath = root.location?.kind === 'wsl'
      ? `\\\\wsl.localhost\\${root.location.distribution}${root.location.path.replace(/\//g, '\\')}` : root.path;
    const counts = !missing && git?.workspacePath === rootPath ? git.directories.get(path) : undefined;
    return <li key={key} className="workspace-directory-tree-node">
      <button type="button" className={`workspace-directory-tree-row${!path ? " workspace-directory-tree-row--root" : ""}`}
        data-ignored={ignored || undefined} aria-label={name} aria-expanded={missing ? undefined : open} disabled={missing}
        style={{ paddingLeft: 8 + depth * 14 }} title={path || root.path} onClick={() => toggle(root, path)}>
        <ChevronRight size={12} aria-hidden="true" className={`workspace-directory-tree-chevron${open ? " workspace-directory-tree-chevron--expanded" : ""}`} />
        {path && (open ? <FolderOpen size={14} aria-hidden="true" /> : <Folder size={14} aria-hidden="true" />)}
        <span className="truncate">{name}</span>
        <WorkspaceGitCountBadges counts={counts} />
        {missing && <span className="workspace-directory-tree-status">{t("workspaceRepositoryMissing")}</span>}
      </button>
      {open && level(root, path, depth + 1)}
    </li>;
  };
  const level = (root: ProjectWorkspaceRoot, path: string, depth: number): ReactNode => {
    const state = levels.get(keyOf(root.id, path));
    return <ul className="workspace-directory-tree-level">
      {state?.page?.entries.map(entry => entry.kind === "directory"
        ? directory(root, entry.path, entry.name, depth, entry.ignored)
        : <FileRow
            key={entry.path}
            projectId={projectId}
            sessionId={sessionId}
            root={root}
            entry={entry}
            depth={depth}
            change={changedFilesByRoot.get(root.id)?.get(normalizeChangePath(entry.path))}
            onOpen={() => openFile(root, entry)}
            onAttach={sessionId ? () => attachFile(root, entry) : undefined}
            onRenamed={(previousPath, nextPath) => handleRenamed(root, previousPath, nextPath)}
          />)}
      {state?.error && <li className="workspace-directory-tree-error" data-error-toast="off" role="alert">
        <span title={state.error}>{t("workspaceDirectoryTreeFailed")}</span>
        <Button variant="ghost" size="sm" onClick={() => void load(root, path, true)}>{locale === "zh" ? "重试" : "Retry"}</Button>
      </li>}
      {state?.loading && <li role="status" className="workspace-directory-tree-status">
        <LoadingIcon size={13} aria-hidden="true" />{t("workspaceDirectoryTreeLoading")}
      </li>}
      {!state?.loading && state?.page?.entries.length === 0 && <li className="workspace-directory-tree-status" style={{ paddingLeft: 27 + depth * 14 }}>{t("workspaceDirectoryTreeEmpty")}</li>}
    </ul>;
  };

  return <nav ref={attachPanel} className="workspace-directory-tree-panel min-h-0 flex-1 overflow-y-auto" aria-label={t("workspaceDirectoryTree")}>
    {rootError ? <div data-error-toast="off" role="alert" className="workspace-directory-tree-error">{rootError}</div>
      : !roots ? <div role="status" className="workspace-directory-tree-status">{t("workspaceDirectoryTreeLoading")}</div>
      : roots.length === 0 ? <div className="workspace-directory-tree-status">{t("workspaceDirectoryTreeEmpty")}</div>
      : <ul className="workspace-directory-tree-level">{roots.map(root => directory(root, "", root.name, 0))}</ul>}
  </nav>;
}

const CHANGE_LABEL_KEYS = {
  modified: "workspaceChangeModified",
  added: "workspaceChangeAdded",
  deleted: "workspaceChangeDeleted",
  renamed: "workspaceChangeRenamed",
  untracked: "workspaceChangeUntracked",
  unknown: "workspaceChangeUnknown",
} as const;

function FileRow({
  projectId, sessionId, root, entry, depth, change, onOpen, onAttach, onRenamed,
}: {
  projectId: string;
  sessionId?: string;
  root: ProjectWorkspaceRoot;
  entry: WorkspaceTreeEntry;
  depth: number;
  change?: string;
  onOpen: () => void;
  onAttach?: () => void;
  onRenamed: (previousPath: string, nextPath: string) => void;
}) {
  const { t } = useLocale();
  const [renaming, setRenaming] = useState(false);
  const [draft, setDraft] = useState(entry.name);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const busyRef = useRef(false);
  const cancelledRef = useRef(false);
  const changeLabel = change ? CHANGE_LABEL_KEYS[change as keyof typeof CHANGE_LABEL_KEYS] ?? "workspaceChangeUnknown" : null;
  const menu = useOptionalContextMenu(() => ({
    label: entry.path,
    entries: fileContextEntries({
      t,
      path: entry.path,
      workspacePath: root.path,
      workspaceLocation: root.location,
      sessionId,
      projectId,
      rootId: root.id,
      onOpen,
      onAttach,
      onRename: () => {
        cancelledRef.current = false;
        setDraft(entry.name);
        setError(null);
        setRenaming(true);
      },
    }),
  }));

  
  
  const attachRenameInput = useCallback((node: HTMLInputElement | null) => {
    inputRef.current = node;
    if (!node) return undefined;
    const frame = requestAnimationFrame(() => {
      node.focus();
      const dot = entry.name.lastIndexOf(".");
      node.setSelectionRange(0, dot > 0 ? dot : entry.name.length);
    });
    return () => {
      cancelAnimationFrame(frame);
      if (inputRef.current === node) inputRef.current = null;
    };
  }, [entry.name]);

  const endRename = () => {
    cancelledRef.current = true;
    setRenaming(false);
    setBusy(false);
    setError(null);
  };

  const commit = async () => {
    if (busyRef.current || cancelledRef.current) return;
    const nextName = draft.trim();
    if (!nextName || nextName === entry.name) { endRename(); return; }
    if (/[\\/]/.test(nextName)) {
      setError(t("workspaceDirectoryTreeInvalidName"));
      return;
    }
    busyRef.current = true;
    setBusy(true);
    setError(null);
    try {
      const result = sessionId
        ? await agentRuntimeApi.renameSessionEnvironmentFile(sessionId, {
            path: entry.path, newName: nextName, rootId: root.id,
          })
        : await projectApi.renameWorkspaceFile(projectId, {
            path: entry.path, newName: nextName, rootId: root.id,
          });
      cancelledRef.current = true;
      setRenaming(false);
      onRenamed(result.previousPath, result.path);
      useNotificationStore.getState().push({ type: "success", message: t("contextFileRenamed"), duration: 1800 });
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
      requestAnimationFrame(() => inputRef.current?.focus());
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  if (renaming) {
    return <li className="workspace-directory-tree-node">
      <div className="workspace-directory-tree-row workspace-directory-tree-row--file"
        style={{ paddingLeft: 27 + depth * 14 }}>
        <FileTypeIcon path={entry.path} size={14} />
        <input
          ref={attachRenameInput}
          className="workspace-directory-tree-rename"
          aria-label={t("contextNewName")}
          value={draft}
          disabled={busy}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") { event.preventDefault(); void commit(); }
            else if (event.key === "Escape") { event.preventDefault(); endRename(); }
          }}
          onBlur={() => { if (!busyRef.current && !cancelledRef.current) void commit(); }}
        />
      </div>
      {error && <p role="alert" className="workspace-directory-tree-error workspace-directory-tree-rename-error"
        style={{ paddingLeft: 27 + depth * 14 }}>{error}</p>}
    </li>;
  }

  return <li className="workspace-directory-tree-node" data-change={change || undefined}>
    <button type="button" className="workspace-directory-tree-row workspace-directory-tree-row--file"
      data-ignored={entry.ignored || undefined} style={{ paddingLeft: 27 + depth * 14 }}
      title={entry.path} onClick={onOpen}
      onContextMenu={menu.onContextMenu} onKeyDown={menu.onKeyDown} aria-haspopup={menu["aria-haspopup"]}>
      <FileTypeIcon path={entry.path} size={14} />
      <span className="workspace-directory-tree-name truncate"
        data-change={change || undefined}
        title={changeLabel ? `${entry.path} · ${t(changeLabel)}` : entry.name}>
        {entry.name}
      </span>
    </button>
  </li>;
}
