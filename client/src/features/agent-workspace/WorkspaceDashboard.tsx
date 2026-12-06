import {
  memo,
  useCallback,
  useMemo,
  useState,
} from "react";
import {
  ChevronRight,
  Folder,
  FolderOpen,
  List,
  RefreshCw,
  MoreHorizontal,
} from "@/shared/ui/icons";
import {
  FileCode2,
  FileDiff,
  FolderTree,
} from "lucide-react";
import type {
  EnvironmentChangeStatus,
  SessionEnvironmentFile,
} from "../../adapters/transport/agentRuntime";
import type {
  WorkspaceEnvironmentRepository,
  WorkspaceEnvironmentView,
} from "./workspaceEnvironmentView";
import {
  DashboardPanel,
  WorkspaceDashboardLayout,
} from "./WorkspaceDashboardLayout";
import { WorkspaceSection as WorkspaceCard } from "./WorkspaceSection";
import { ChangedFilesViewport } from "./ChangedFilesViewport";
import { ChangedLinesStat } from "./ChangedLinesStat";
import "../workspace/workspaceProjects.css";
import { useLocale } from "../../shared/hooks/useLocale";
import { useContextMenu } from "../../shared/ui/context-menu/ContextMenuProvider";
import { fileContextEntries } from "./workspaceContextMenus";
import type { I18nKey } from "../../shared/lib/i18n";
import { agentRuntimeApi } from "../../adapters/transport/agentRuntime";
import { FileTypeIcon } from "./FileTypeIcon";
import {
  openWorkspaceDiff,
  openWorkspaceFile,
  useSessionWorkspaceStore,
  workspaceLayoutOf,
} from "./state/sessionWorkspaceStore";
import { SessionBackgroundTasks } from "./SessionBackgroundTasks";
import { RepositoryBranchPicker } from "./RepositoryBranchPicker";
import { WorkspaceProjectSwitcher } from "./WorkspaceProjectSwitcher";
import { SessionPlansCard } from "./SessionPlansCard";
import { useSessionPlanRevisions } from "./useSessionPlanRevisions";
import { useAgentSessionStore } from "./state/agentSessionStore";
import { SessionCommitDialog } from "./SessionCommitDialog";
import { SessionPushDialog } from "./SessionPushDialog";
import { onGitSyncCompleted } from "../git/gitSyncEvents";
import { useShellStore } from "../../shared/state/shellStore";
import { useAgentCheckoutFollow } from "./useAgentCheckoutFollow";

function fileName(filePath: string): string {
  return filePath.split(/[\\/]/).pop() || filePath;
}

interface ChangedFileDirectory {
  name: string;
  path: string;
  directories: ChangedFileDirectory[];
  files: SessionEnvironmentFile[];
}


function buildChangedFileTree(
  files: SessionEnvironmentFile[],
): ChangedFileDirectory {
  const root: ChangedFileDirectory = {
    name: "",
    path: "",
    directories: [],
    files: [],
  };
  const directories = new Map<string, ChangedFileDirectory>([["", root]]);

  for (const file of files) {
    const segments = file.path.split(/[\\/]/).filter(Boolean);
    segments.pop();
    let parent = root;
    let currentPath = "";

    for (const segment of segments) {
      currentPath = currentPath ? `${currentPath}/${segment}` : segment;
      let directory = directories.get(currentPath);
      if (!directory) {
        directory = {
          name: segment,
          path: currentPath,
          directories: [],
          files: [],
        };
        directories.set(currentPath, directory);
        parent.directories.push(directory);
      }
      parent = directory;
    }
    parent.files.push(file);
  }

  const sort = (directory: ChangedFileDirectory) => {
    directory.directories.sort((a, b) => a.name.localeCompare(b.name));
    directory.files.sort((a, b) =>
      fileName(a.path).localeCompare(fileName(b.path)),
    );
    directory.directories.forEach(sort);
  };
  sort(root);
  return root;
}

const CHANGE_META: Record<
  EnvironmentChangeStatus,
  { letter: string; tone: string; labelKey: I18nKey }
> = {
  added: {
    letter: "A",
    tone: "bg-success/15 text-success",
    labelKey: "workspaceChangeAdded",
  },
  modified: {
    letter: "M",
    tone: "bg-warning/15 text-warning",
    labelKey: "workspaceChangeModified",
  },
  deleted: {
    letter: "D",
    tone: "bg-danger/15 text-danger",
    labelKey: "workspaceChangeDeleted",
  },
  renamed: {
    letter: "R",
    tone: "bg-primary/15 text-primary",
    labelKey: "workspaceChangeRenamed",
  },
  untracked: {
    letter: "U",
    tone: "bg-primary/15 text-primary",
    labelKey: "workspaceChangeUntracked",
  },
  unknown: {
    letter: "?",
    tone: "bg-foreground/10 text-muted-foreground",
    labelKey: "workspaceChangeUnknown",
  },
};

function WorkspaceFilesDashboardPanel({
  sessionId,
  projectId,
  repositories,
  outputFiles = [],
  workspacePath,
}: {
  sessionId: string;
  projectId: string;
  repositories: WorkspaceEnvironmentRepository[];
  outputFiles?: string[];
  workspacePath?: string;
}) {
  const { t } = useLocale();
  const fileRepositories =
    repositories.length > 0
      ? repositories
      : [
          {
            rootId: "",
            name: "Workspace",
            outputFiles,
            workspacePath: workspacePath ?? "",
          },
        ];
  const outputs = fileRepositories.flatMap((repository) =>
    (repository.outputFiles ?? []).map((path) => ({
      path,
      rootId: repository.rootId,
      rootName: repository.name,
      workspacePath: repository.workspacePath,
      sessionId,
    })),
  );

  if (outputs.length === 0) return null;

  return (
    <WorkspaceCard
      icon={<FileCode2 size={13} />}
      title={t("workspaceCardOutputs")}
      storageKey={`${projectId}:files`}
    >
      <OutputFiles
        files={outputs}
        onOpen={({ path, rootId, rootName }) =>
          openWorkspaceFile(sessionId, path, null, rootId, rootName)
        }
      />
    </WorkspaceCard>
  );
}

export const WorkspaceDashboard = memo(function WorkspaceDashboard({
  sessionId,
  environment: providedEnvironment,
  loading: providedLoading,
  reload: providedReload,
}: {
  sessionId: string | null;
  environment?: WorkspaceEnvironmentView | null;
  loading?: boolean;
  reload?: () => void | Promise<void>;
}) {
  const { t } = useLocale();
  const projectId = useShellStore((state) => state.currentProjectId);
  
  const environment = providedEnvironment ?? null;
  const loading = providedLoading ?? false;
  const reload = providedReload ?? (() => undefined);
  const [changedFilesView, setChangedFilesView] = useState<"tree" | "flat">(
    "flat",
  );
  const selectedRootId = useSessionWorkspaceStore(
    (state) => workspaceLayoutOf(state).selectedRootId,
  );
  const selectRepository = useSessionWorkspaceStore(
    (state) => state.selectRepository,
  );
  const onSelectRepository = useCallback((rootId: string) => {
    if (sessionId) selectRepository(sessionId, rootId);
  }, [sessionId, selectRepository]);
  useAgentCheckoutFollow(sessionId, environment?.projectId ?? projectId);

  
  const currentPlanRevision = useAgentSessionStore((state) => {
    const plan = state.sessions.find((item) => item.id === sessionId)
      ?.sessionMetadata?.plan;
    return typeof plan?.revision === "number" ? plan.revision : undefined;
  });
  const sessionStatus = useAgentSessionStore(
    (state) =>
      state.sessions.find((item) => item.id === sessionId)?.status ?? "",
  );
  const plans = useSessionPlanRevisions(
    sessionId,
    currentPlanRevision !== undefined,
    `${sessionStatus}:${currentPlanRevision ?? 0}`,
  );
  const repositories = environment?.repositories ?? [];
  const repository =
    repositories.find((root) => root.rootId === selectedRootId) ??
    repositories[0];
  const repositoryEnvironment =
    environment && repository ? { ...environment, ...repository } : environment;
  const openDiff = (filePath: string) => {
    if (!sessionId) return;
    if (repository)
      openWorkspaceDiff(
        sessionId,
        filePath,
        repository.rootId,
        repository.name,
      );
    else openWorkspaceDiff(sessionId, filePath);
  };

  const [revertingPaths, setRevertingPaths] = useState<ReadonlySet<string>>(
    () => new Set<string>(),
  );

  const revertFile = useCallback(
    async (file: SessionEnvironmentFile, rootId?: string) => {
      if (!sessionId) return;
      const confirmMessage = file.untracked
        ? t("workspaceRevertUntrackedConfirm", { file: fileName(file.path) })
        : t("workspaceRevertConfirm", { file: fileName(file.path) });
      if (!window.confirm(confirmMessage)) return;
      const key = `${rootId ?? "primary"}:${file.path}`;
      setRevertingPaths((current) => new Set(current).add(key));
      try {
        await agentRuntimeApi.restoreSessionFile(sessionId, {
          path: file.path,
          ...(rootId ? { rootId } : {}),
        });
        await reload();
      } catch (error) {
        window.alert(
          error instanceof Error && error.message
            ? error.message
            : t("workspaceRevertFailed"),
        );
      } finally {
        setRevertingPaths((current) => {
          const next = new Set(current);
          next.delete(key);
          return next;
        });
      }
    },
    [sessionId, reload, t],
  );

  const changedFiles = repositoryEnvironment?.changedFiles ?? [];
  const changedFileTree = useMemo(
    () => buildChangedFileTree(changedFiles),
    [changedFiles],
  );
  const stagedFiles = changedFiles.filter((file) => file.staged).length;
  
  const changedLines = useMemo(
    () =>
      changedFiles.reduce(
        (total, file) => ({
          additions: total.additions + file.additions,
          deletions: total.deletions + file.deletions,
        }),
        { additions: 0, deletions: 0 },
      ),
    [changedFiles],
  );
  const changedLineTotal = changedLines.additions + changedLines.deletions;

  if (!sessionId)
    return <div className="ws-placeholder">{t("workspaceSelectSession")}</div>;

  return (
    <WorkspaceDashboardLayout key={environment?.projectId ?? projectId ?? "default"}>
      {environment && repositoryEnvironment ? (
        <>
          {repository && (
            <WorkspaceProjectSwitcher key={environment.projectId} sessionId={sessionId} projectId={environment.projectId}
              repositories={repositories} selectedRootId={repository.rootId}
              onSelect={onSelectRepository} reload={reload} />
          )}
          {(!repository || repository.status !== "ready") && (
            <DashboardPanel id="repository">
              <RepositoryCard
                key={repository?.rootId ?? "primary"}
                environment={repositoryEnvironment}
                repository={repository}
                loading={loading}
                reload={reload}
              />
            </DashboardPanel>
          )}
          {(!repository || repository.status === "ready") && (
            <DashboardPanel id="changes">
              <WorkspaceCard
                icon={<FileDiff size={13} />}
                title={t("workspaceCardChanges")}
                storageKey={`${sessionId}:changes`}
                actions={
                  changedFiles.length > 0 ? <div
                    className="ws-view-toggle"
                    role="group"
                    aria-label={t("workspaceChangeView")}
                  >
                    <button
                      type="button"
                      aria-label={t("workspaceTreeView")}
                      title={t("workspaceTreeView")}
                      aria-pressed={changedFilesView === "tree"}
                      onClick={() => setChangedFilesView("tree")}
                    >
                      <FolderTree size={11} />
                    </button>
                    <button
                      type="button"
                      aria-label={t("workspaceFlatView")}
                      title={t("workspaceFlatView")}
                      aria-pressed={changedFilesView === "flat"}
                      onClick={() => setChangedFilesView("flat")}
                    >
                      <List size={11} />
                    </button>
                  </div> : null
                }
                summary={
                  stagedFiles > 0 || changedLineTotal > 0 ? (
                    <span className="inline-flex items-center gap-1.5">
                      {stagedFiles > 0 && (
                        <span>
                          {t("workspaceStagedCount", { count: stagedFiles })}
                        </span>
                      )}
                      <ChangedLinesStat
                        additions={changedLines.additions}
                        deletions={changedLines.deletions}
                        title={t("workspaceChangedLinesTotal", {
                          count: changedLineTotal,
                        })}
                      />
                    </span>
                  ) : null
                }
              >
                {changedFiles.length === 0 ? (
                  <div className="ws-empty">{t("workspaceNoChanges")}</div>
                ) : <ChangedFilesViewport ariaLabel={t("workspaceCardChanges")}>
                {changedFilesView === "tree" ? (
                  <ChangedFileTree
                    key={repository?.rootId}
                    directory={changedFileTree}
                    onOpen={openDiff}
                    onRevert={(file, rootId) => void revertFile(file, rootId)}
                    revertingPaths={revertingPaths}
                    sessionId={sessionId}
                    rootId={repository?.rootId}
                    rootName={repository?.name}
                    workspacePath={repositoryEnvironment?.workspacePath}
                  />
                ) : (
                  changedFiles.map((file) => (
                    <ChangedFileRow
                      key={`${file.status}:${file.path}`}
                      file={file}
                      onOpen={() => openDiff(file.path)}
                      onRevert={(revertTarget, rootId) =>
                        void revertFile(revertTarget, rootId)
                      }
                      reverting={revertingPaths.has(
                        `${repository?.rootId ?? "primary"}:${file.path}`,
                      )}
                      sessionId={sessionId}
                      rootId={repository?.rootId}
                      rootName={repository?.name}
                      workspacePath={repositoryEnvironment?.workspacePath}
                    />
                  ))
                )}
                </ChangedFilesViewport>}
              </WorkspaceCard>
            </DashboardPanel>
          )}

          <DashboardPanel id="files">
            <WorkspaceFilesDashboardPanel
              sessionId={sessionId}
              projectId={environment.projectId}
              repositories={repositories}
              outputFiles={environment.outputFiles}
              workspacePath={environment.workspacePath}
            />
          </DashboardPanel>
        </>
      ) : loading ? (
        <div className="ws-placeholder">{t("workspaceLoading")}</div>
      ) : null}
      {plans.length > 0 && (
        <DashboardPanel id="plans">
          <SessionPlansCard
            sessionId={sessionId}
            plans={plans}
            currentRevision={currentPlanRevision}
            storageKey={`${projectId ?? "default"}:plans`}
          />
        </DashboardPanel>
      )}
      <DashboardPanel id="processes">
        <SessionBackgroundTasks
          key={sessionId}
          sessionId={sessionId}
          environment={environment}
          projectId={environment?.projectId ?? projectId ?? null}
        />
      </DashboardPanel>
    </WorkspaceDashboardLayout>
  );
});

interface ChangeRowContext {
  sessionId: string;
  rootId?: string;
  rootName?: string;
  workspacePath?: string;
  onRevert?: (file: SessionEnvironmentFile, rootId?: string) => void;
  revertingPaths?: ReadonlySet<string>;
}

function ChangedFileTree({
  directory,
  onOpen,
  depth = 0,
  ...context
}: {
  directory: ChangedFileDirectory;
  onOpen: (path: string) => void;
  depth?: number;
} & ChangeRowContext) {
  return (
    <>
      {directory.directories.map((child) => (
        <ChangedFileFolder
          key={child.path}
          directory={child}
          onOpen={onOpen}
          depth={depth}
          {...context}
        />
      ))}
      {directory.files.map((file) => (
        <ChangedFileRow
          key={`${file.status}:${file.path}`}
          file={file}
          depth={depth}
          onOpen={() => onOpen(file.path)}
          reverting={
            context.revertingPaths?.has(
              `${context.rootId ?? "primary"}:${file.path}`,
            ) ?? false
          }
          {...context}
        />
      ))}
    </>
  );
}

function ChangedFileFolder({
  directory,
  onOpen,
  depth,
  ...context
}: {
  directory: ChangedFileDirectory;
  onOpen: (path: string) => void;
  depth: number;
} & ChangeRowContext) {
  const [expanded, setExpanded] = useState(true);
  const FolderIcon = expanded ? FolderOpen : Folder;
  return (
    <div className="ws-tree-directory" data-directory-path={directory.path}>
      <button
        type="button"
        className="ws-tree-folder"
        style={{ paddingLeft: `${6 + depth * 14}px` }}
        title={directory.path}
        aria-expanded={expanded}
        onClick={() => setExpanded((value) => !value)}
      >
        <ChevronRight size={10} className="ws-tree-chevron" />
        <FolderIcon size={12} className="ws-tree-folder-icon" />
        <span>{directory.name}</span>
      </button>
      {expanded && (
        <ChangedFileTree
          directory={directory}
          onOpen={onOpen}
          depth={depth + 1}
          {...context}
        />
      )}
    </div>
  );
}

function RepositoryCard({
  environment,
  repository,
  loading,
  reload,
}: {
  environment: WorkspaceEnvironmentView;
  repository?: WorkspaceEnvironmentRepository;
  loading: boolean;
  reload: () => void | Promise<void>;
}) {
  const { t } = useLocale();
  const [commitOpen, setCommitOpen] = useState(false);
  const [pushOpen, setPushOpen] = useState(false);
  const [branchRequest, setBranchRequest] = useState(0);
  
  
  const attachSyncWatcher = useCallback(
    (node: HTMLElement | null) => {
      if (!node) return undefined;
      return onGitSyncCompleted((completion) => {
        if (completion.projectId && completion.projectId !== environment.projectId)
          return;
        reload();
      });
    },
    [environment.projectId, reload],
  );
  const changedCount = environment.changedFiles.length;
  const unavailable = repository && repository.status !== "ready";
  const menu = useContextMenu(() => ({
    label: repository?.name ?? environment.branch,
    entries: [
      {
        type: "action",
        id: "refresh",
        label: t("workspaceRefresh"),
        disabled: loading,
        run: () => reload(),
      },
      {
        type: "action",
        id: "branch",
        label: t("contextSwitchBranch"),
        restoreFocus: false,
        run: () => setBranchRequest((value) => value + 1),
      },
      { type: "separator" },
      {
        type: "action",
        id: "commit",
        label: t("workspaceCommitPush"),
        disabled: Boolean(loading || unavailable || changedCount === 0),
        restoreFocus: false,
        run: () => setCommitOpen(true),
      },
      ...(repository && (repository.unpushedCommitCount ?? 0) > 0
        ? [
            {
              type: "action" as const,
              id: "push",
              label: t("workspacePushOnly"),
              disabled: Boolean(loading || unavailable),
              restoreFocus: false,
              run: () => setPushOpen(true),
            },
          ]
        : []),
    ],
  }));
  return (
    <section
      ref={attachSyncWatcher}
      className="ws-card ws-card--repo"
      onContextMenu={menu.onContextMenu}
      onKeyDown={menu.onKeyDown}
    >
      <div className="ws-card-head ws-repository-heading">
        {repository && (
          <div className="ws-repo-project">
            <Folder size={12} />
            <strong>{repository.name}</strong>
          </div>
        )}
        <div className="ws-repo-head">
          <RepositoryBranchPicker
            key={`${environment.projectId}:${repository?.rootId ?? "primary"}`}
            sessionId={environment.sessionId}
            projectId={environment.projectId}
            rootId={repository?.rootId}
            branch={environment.branch}
            counts={{
              dirty: changedCount,
              ahead: repository?.unpushedCommitCount ?? 0,
              behind: repository?.behindCommitCount ?? 0,
            }}
            openRequest={branchRequest}
            disabled={unavailable}
            onSwitched={() => void reload()}
          />
          {unavailable && (
            <span className="ws-repo-state bg-warning/15 text-warning">
              {t(
                repository.status === "missing"
                  ? "workspaceRepositoryMissing"
                  : repository.status === "not_repository"
                    ? "workspaceRepositoryNotGit"
                    : "workspaceRepositoryError",
              )}
            </span>
          )}
          <button
            type="button"
            className="ws-icon-button"
            onClick={() => void reload()}
            disabled={loading}
            aria-label={t("workspaceRefresh")}
            title={t("workspaceRefresh")}
          >
            <RefreshCw size={11} className={loading ? "animate-spin" : ""} />
          </button>
        </div>
      </div>
      {commitOpen && (
        <SessionCommitDialog
          isOpen
          sessionId={environment.sessionId}
          projectId={environment.projectId}
          rootId={repository?.rootId}
          rootName={repository?.name}
          branch={environment.branch}
          changedFiles={changedCount}
          repositories={environment.repositories}
          onClose={() => {
            setCommitOpen(false);
            void reload();
          }}
          onCommitted={() => void reload()}
        />
      )}
      {pushOpen && repository && (
        <SessionPushDialog
          isOpen
          sessionId={environment.sessionId}
          rootId={repository.rootId}
          rootName={repository.name}
          branch={repository.branch}
          pendingCount={repository.unpushedCommitCount}
          onClose={() => setPushOpen(false)}
          onPushed={() => void reload()}
        />
      )}
    </section>
  );
}

function ChangedFileRow({
  file,
  onOpen,
  depth = 0,
  onRevert,
  reverting = false,
  sessionId,
  rootId,
  rootName,
  workspacePath,
}: {
  file: SessionEnvironmentFile;
  onOpen: () => void;
  depth?: number;
  reverting?: boolean;
} & Omit<ChangeRowContext, "revertingPaths">) {
  const { t } = useLocale();
  const meta = CHANGE_META[file.status] ?? CHANGE_META.unknown;
  const name = fileName(file.path);
  const menu = useContextMenu(() => ({
    label: file.path,
    entries: fileContextEntries({
      t,
      path: file.path,
      workspacePath,
      sessionId,
      rootId,
      onDiff: onOpen,
      onOpen: () =>
        openWorkspaceFile(sessionId, file.path, null, rootId, rootName),
      canOpenFile: file.status !== "deleted",
      canRevert: Boolean(onRevert),
      onRevert: () => onRevert?.(file, rootId),
      busy: reverting,
    }),
  }));

  return (
    <div
      className="ws-row"
      style={{ paddingLeft: `${6 + depth * 14}px` }}
      onContextMenu={menu.onContextMenu}
      onKeyDown={menu.onKeyDown}
    >
      <button
        type="button"
        className="flex min-w-0 flex-1 items-center gap-2 text-left"
        title={file.path}
        onClick={onOpen}
        aria-haspopup="menu"
      >
        <span className={`ws-badge ${meta.tone}`} title={t(meta.labelKey)}>
          {meta.letter}
        </span>
        <FileTypeIcon path={file.path} size={11} />
        <span className="ws-row-main ws-row-main--file">
          <span className="ws-row-file">{name}</span>
        </span>
        <ChangedLinesStat
          additions={file.additions}
          deletions={file.deletions}
        />
      </button>
      <button
        type="button"
        className="ws-icon-button"
        aria-label={t("contextMoreActions")}
        aria-haspopup="menu"
        onClick={(event) => menu.openFromAnchor(event.currentTarget)}
      >
        <MoreHorizontal size={12} />
      </button>
    </div>
  );
}

function OutputFileRow({
  file,
  onOpen,
}: {
  file: {
    path: string;
    rootId: string;
    rootName: string;
    workspacePath: string;
    sessionId: string;
  };
  onOpen: () => void;
}) {
  const { t } = useLocale();
  const menu = useContextMenu(() => ({
    label: file.path,
    entries: fileContextEntries({
      t,
      path: file.path,
      workspacePath: file.workspacePath,
      sessionId: file.sessionId,
      rootId: file.rootId,
      onOpen,
    }),
  }));
  return (
    <button
      type="button"
      className="ws-row"
      title={file.path}
      onClick={onOpen}
      onContextMenu={menu.onContextMenu}
      onKeyDown={menu.onKeyDown}
      aria-haspopup="menu"
    >
      <FileTypeIcon path={file.path} size={11} />
      <span className="ws-row-main">
        <span className="ws-row-file">{fileName(file.path)}</span>
      </span>
    </button>
  );
}

function OutputFiles({
  files,
  onOpen,
}: {
  files: Array<{
    path: string;
    rootId: string;
    rootName: string;
    workspacePath: string;
    sessionId: string;
  }>;
  onOpen: (file: { path: string; rootId: string; rootName: string }) => void;
}) {
  return files.map((file) => (
    <OutputFileRow
      key={`${file.rootId}:${file.path}`}
      file={file}
      onOpen={() => onOpen(file)}
    />
  ));
}
