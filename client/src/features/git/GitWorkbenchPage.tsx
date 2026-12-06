import { LoadingIcon } from "@/shared/ui/ui/LoadingIcon";
import { useCallback, useRef, useState, useSyncExternalStore } from "react";
import { useParams, useSearchParams } from "react-router-dom";
import {
  projectApi,
  type GitWorkspaceSummary,
  type ProjectWorkspaceRoot,
} from "../../adapters/transport/project";
import { GitToolbarContent } from "./GitToolbarPortal";
import { requestGitSync } from "./gitSyncTarget";
import { onGitSyncCompleted } from "./gitSyncEvents";
import GitHistoryTree from "./GitHistoryTree";
import { GitProjectSwitcher } from "./GitProjectSwitcher";
import { GitWorktreesView } from "./GitWorktreesView";
import { Button } from "../../shared/ui/ui/Button";
import { fetchStaleResource, readStaleResource, writeStaleResource } from "../../shared/lib/staleResource";
import { onApiRecovery } from "../../shared/lib/apiConnectivity";
import "./gitWorkbench.css";
import "./gitHistory.css";
type View = "branches" | "worktrees";
type GitWorkbenchIndex = {
  roots: ProjectWorkspaceRoot[];
};


const noSnapshot = () => null;
const noopRelease = () => {};

const gitWorkbenchIndexKey = (projectId: string) => `git-workbench:index:${projectId}`;
const gitWorkspaceKey = (projectId: string, rootId: string, mode: "inventory" | "full") =>
  `git-workbench:workspace:${mode}:${projectId}:${rootId}`;
export default function GitWorkbenchPage() {
  const { projectId } = useParams();
  if (!projectId) return null;
  return <GitWorkbench key={projectId} projectId={projectId} />;
}
function GitWorkbench({ projectId }: { projectId: string }) {
  const [searchParams, setSearchParams] = useSearchParams();
  const requestedView = searchParams.get("view");
  const view: View = requestedView === "worktrees" ? "worktrees" : "branches";
  const setView = (next: View) =>
    setSearchParams(
      (current) => {
        const params = new URLSearchParams(current);
        params.set("view", next);
        return params;
      },
      { replace: true },
    );
  const cachedIndex = readStaleResource<GitWorkbenchIndex>(gitWorkbenchIndexKey(projectId));
  const [roots, setRoots] = useState<ProjectWorkspaceRoot[]>(() => cachedIndex?.roots ?? []);
  const [rootId, setRootId] = useState<string | null>(() => {
    const available = cachedIndex?.roots.filter((root) => root.status === "available") ?? [];
    return available.find(root => root.id === searchParams.get("rootId"))?.id ?? available[0]?.id ?? null;
  });
  const [worktreeBusy, setWorktreeBusy] = useState(false);
  const statusReadVersion = useRef(0);
  const [inventoryReady, setInventoryReady] = useState<string | null>(null);
  const [workspaceRevision, setWorkspaceRevision] = useState(0);
  const requestedRootId = searchParams.get("rootId");
  
  
  
  if (roots.length > 0 && !worktreeBusy) {
    const requested = roots.find(
      root => root.id === requestedRootId && root.status === "available",
    );
    if (requested && requested.id !== rootId) setRootId(requested.id);
  }
  const [workspace, setWorkspace] = useState<GitWorkspaceSummary | null>(() =>
    rootId ? readStaleResource<GitWorkspaceSummary>(gitWorkspaceKey(projectId, rootId, "inventory")) ?? null : null,
  );
  const [error, setError] = useState("");
  const [branchError, setBranchError] = useState("");
  const [recoveryKey, setRecoveryKey] = useState(0);
  const [loading, setLoading] = useState(() => cachedIndex === undefined);
  const [branchLoading, setBranchLoading] = useState(() =>
    rootId !== null && readStaleResource<GitWorkspaceSummary>(gitWorkspaceKey(projectId, rootId, "inventory")) === undefined,
  );
  const requestedRootIdRef = useRef(requestedRootId);
  requestedRootIdRef.current = requestedRootId;
  const selectRoot = (id: string) => {
    setRootId(id);
    setSearchParams(
      (current) => {
        const next = new URLSearchParams(current);
        next.set("rootId", id);
        next.delete("commit");
        return next;
      },
      { replace: true },
    );
  };
  
  const subscribeIndex = useCallback(() => {
    let active = true;
    projectApi.getWorkspace(projectId)
      .then(nextWorkspace => {
        if (!active) return;
        writeStaleResource(gitWorkbenchIndexKey(projectId), { roots: nextWorkspace.roots });
        setRoots(nextWorkspace.roots);
        setRootId(current => {
          if (current && nextWorkspace.roots.some(root => root.id === current && root.status === "available")) return current;
          const requested = requestedRootIdRef.current;
          return nextWorkspace.roots.find(root => root.id === requested && root.status === "available")?.id ?? nextWorkspace.roots.find(root => root.status === "available")?.id ?? null;
        });
      })
      .catch(err => { if (active) setError(String(err.message ?? err)); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [projectId, recoveryKey]);
  useSyncExternalStore(subscribeIndex, noSnapshot, noSnapshot);
  const subscribeInventory = useCallback(() => {
    if (rootId === null) return noopRelease;
    let active = true;
    const key = gitWorkspaceKey(projectId, rootId, "inventory");
    setWorkspace(readStaleResource<GitWorkspaceSummary>(key) ?? null);
    setBranchError("");
    setBranchLoading(true);
    setInventoryReady(null);
    void fetchStaleResource(key, () => projectApi.listGitWorkspaces(projectId, rootId, "inventory"))
      .then((value) => {
        writeStaleResource(key, value);
        if (active) {
          setWorkspace(value);
          setInventoryReady(`${projectId}/${rootId}/${workspaceRevision}`);
        }
      })
      .catch((err) => {
        if (active) setBranchError(String(err.message ?? err));
      })
      .finally(() => {
        if (active) setBranchLoading(false);
      });
    return () => {
      active = false;
    };
  }, [projectId, rootId, workspaceRevision, recoveryKey]);
  useSyncExternalStore(subscribeInventory, noSnapshot, noSnapshot);
  const subscribeWorktreeStatus = useCallback(() => {
    if (view !== "worktrees" || rootId === null || inventoryReady !== `${projectId}/${rootId}/${workspaceRevision}`) return noopRelease;
    let active = true;
    const version = ++statusReadVersion.current;
    const key = gitWorkspaceKey(projectId, rootId, "full");
    const cached = readStaleResource<GitWorkspaceSummary>(key);
    if (cached) setWorkspace(cached);
    void projectApi.listGitWorkspaces(projectId, rootId)
      .then((value) => {
        if (active && version === statusReadVersion.current) {
          writeStaleResource(key, value);
          setWorkspace(value);
        }
      })
      .catch(err => { if (active) setBranchError(String(err.message ?? err)); });
    return () => { active = false; };
  }, [view, projectId, rootId, workspaceRevision, inventoryReady, recoveryKey]);
  useSyncExternalStore(subscribeWorktreeStatus, noSnapshot, noSnapshot);
  const subscribeRecovery = useCallback(
    () => onApiRecovery(() => setRecoveryKey((value) => value + 1)),
    [],
  );
  useSyncExternalStore(subscribeRecovery, noSnapshot, noSnapshot);
  const subscribeSyncCompleted = useCallback(
    () =>
      onGitSyncCompleted((completion) => {
        if (completion.projectId && completion.projectId !== projectId) return;
        setWorkspaceRevision((value) => value + 1);
      }),
    [projectId],
  );
  useSyncExternalStore(subscribeSyncCompleted, noSnapshot, noSnapshot);
  return (
    <main
      className={`git-workbench git-workbench-modern ${view === "branches" ? "git-history-page" : ""}`}
    >
      <GitToolbarContent>
        <GitProjectSwitcher
          roots={roots}
          rootId={rootId}
          workspace={workspace}
          disabled={worktreeBusy}
          onSelect={selectRoot}
          onPull={
            rootId
              ? () =>
                  requestGitSync({
                    kind: "project",
                    projectId,
                    rootId: rootId ?? undefined,
                  })
              : undefined
          }
        />
        {workspace?.checkout?.branch ? (
          <span className="git-titlebar-branch">{workspace.checkout.branch}</span>
        ) : null}
        {workspace?.checkout && workspace.checkout.ahead > 0 ? (
          <span className="git-titlebar-ahead">+{workspace.checkout.ahead}</span>
        ) : null}
        <nav aria-label="Git 视图" className="git-island-views">
          {(
            [
              ["branches", "历史"],
              ["worktrees", "工作树"],
            ] as [View, string][]
          ).map(([id, label]) => (
            <button
              key={id}
              data-island-option={id}
              type="button"
              className="git-titlebar-tab git-control"
              aria-current={view === id ? "page" : undefined}
              disabled={worktreeBusy}
              onClick={() => setView(id)}
            >
              {label}
            </button>
          ))}
        </nav>
        <select
          className="git-island-view-select"
          aria-label="Git 视图"
          value={view}
          disabled={worktreeBusy}
          onChange={(event) => setView(event.target.value as View)}
        >
          <option value="branches">历史</option>
          <option value="worktrees">工作树</option>
        </select>
      </GitToolbarContent>
      <div className="git-workbench-shell">
        <section className="git-workbench-main">

          <h1 className="sr-only">{view === "branches" ? "历史" : "工作树"}</h1>
      {error && (
        <p className="mr-error" role="alert">
          {error}
        </p>
      )}
      {branchError && (
        <p className="mr-error" role="alert">
          仓库信息不可用：{branchError}
        </p>
      )}
      {loading ? (
        <div className="mr-empty" role="status">
          正在加载 Git 工作台…
        </div>
      ) : (
        <>
          {view === "worktrees" && (
            rootId === null || (branchLoading && !workspace) ? <p className="mr-empty" role="status">正在读取工作树…</p> : !workspace ?
            <div className="mr-empty"><p>无法读取工作树，请检查仓库路径与权限。</p><Button onClick={() => setWorkspaceRevision(value => value + 1)}>重试</Button></div> :
            <GitWorktreesView key={`${projectId}/${rootId}`} projectId={projectId} rootId={rootId || undefined}
              repositoryName={roots.find(root => root.id === rootId)?.name ?? "当前仓库"}
              workspace={workspace} onUpdate={value => {
                statusReadVersion.current++;
                writeStaleResource(gitWorkspaceKey(projectId, rootId ?? "", "full"), value);
                setWorkspace(value);
              }} onBusy={setWorktreeBusy}
              onHistory={item => setSearchParams(current => { const next = new URLSearchParams(current); next.set("view", "branches"); if (rootId) next.set("rootId", rootId); next.set("commit", item.head); return next; })} />
          )}
          {view === "branches" && (
            <section className="mr-history-card flex min-h-0 flex-1 flex-col">
              {branchLoading && !workspace ? (
                <div
                  role="status"
                  className="git-history-loading flex flex-1 items-center justify-center gap-3 rounded-[20px] border border-[var(--ui-line)] bg-[var(--ui-panel)] text-sm text-[var(--ui-subtle)]"
                >
                  <LoadingIcon size={17} />
                  正在加载提交历史…
                </div>
              ) : !workspace ? (
                <p className="mr-empty">无法读取仓库历史。</p>
              ) : (
                <GitHistoryTree
                  key={`${projectId}/${rootId}`}
                  workspace={workspace}
                  projectId={projectId}
                  rootId={rootId ?? undefined}
                  focusCommitId={searchParams.get("commit") ?? undefined}
                  onRefreshWorkspace={() =>
                    setWorkspaceRevision((value) => value + 1)
                  }
                />
              )}
            </section>
          )}
        </>
      )}
        </section>
      </div>
    </main>
  );
}
