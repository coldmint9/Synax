import { useCallback, useId, useMemo, useRef, useState, useSyncExternalStore, type UIEvent } from "react";
import {
  Combobox,
  ComboboxInput,
  ComboboxOption,
  ComboboxOptions,
} from "@headlessui/react";
import {
  Popover,
  PopoverButton,
  PopoverPanel,
} from "@/shared/ui/ui/Popover";
import {
  Check,
  MoreHorizontal,
  Search,
} from "@/shared/ui/icons";
import {
  Cloud,
  ArrowDownToLine,
  GitBranch,
  GitBranchPlus,
  GitMerge,
} from "lucide-react";
import { AlertDialog, DialogContent, DialogTitle, DialogBody, DialogFooter } from "@/shared/ui/ui/Dialog";
import { requestGitSync } from "../git/gitSyncTarget";
import { Button } from "@/shared/ui/ui/Button";
import {
  agentRuntimeApi,
  type SessionGitBranches,
} from "../../adapters/transport/agentRuntime";
import { useLocale } from "../../shared/hooks/useLocale";
import { refreshWorkspace } from "./workspaceRefresh";
import { RepositoryGitMenu, type RepositoryGitCounts } from "./RepositoryGitMenu";
import { BranchCreateDialog } from "./BranchCreateDialog";
import { BranchUpstreamDialog } from "./BranchUpstreamDialog";
import { fetchStaleResource, readStaleResource, writeStaleResource } from "../../shared/lib/staleResource";
import { useOptionalContextMenu } from "../../shared/ui/context-menu/ContextMenuProvider";
import { LoadingIcon } from "@/shared/ui/ui/LoadingIcon";


const PAGE_SIZE = 60;






const BRANCH_SUBSCRIPTION_SNAPSHOT = 0;
function branchSubscriptionSnapshot(): number {
  return BRANCH_SUBSCRIPTION_SNAPSHOT;
}
const noopRelease = () => {};

interface Props {
  sessionId: string;
  rootId?: string;
  branch: string;
  disabled?: boolean;
  onSwitched: () => void;
  openRequest?: number;
  
  projectId?: string;
  
  counts?: RepositoryGitCounts | null;
}

export function RepositoryBranchPicker(props: Props) {
  return (
    <>
      <Popover key={`${props.sessionId}:${props.rootId ?? ""}`}>
        {({ open, close }) => (
          <BranchPickerContent {...props} open={open} close={close} />
        )}
      </Popover>
      <RepositoryGitMenu
        sessionId={props.sessionId}
        projectId={props.projectId}
        rootId={props.rootId}
        branch={props.branch}
        counts={props.counts}
        disabled={props.disabled}
        onChanged={props.onSwitched}
      />
    </>
  );
}

function BranchPickerContent({
  sessionId,
  rootId,
  branch,
  disabled,
  onSwitched,
  openRequest,
  open,
  close,
}: Props & { open: boolean; close: () => void }) {
  const { locale } = useLocale();
  const zh = locale === "zh";
  const [query, setQuery] = useState("");
  
  const [limits, setLimits] = useState({ local: PAGE_SIZE, remote: PAGE_SIZE });
  
  const [createFrom, setCreateFrom] = useState<string | null>(null);
  
  const [upstreamFor, setUpstreamFor] = useState<string | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const lastOpenRequest = useRef<number | undefined>(undefined);
  const cacheKey = `session-git-branches:${sessionId}:${rootId ?? ""}`;
  const [data, setData] = useState<SessionGitBranches | null>(() =>
    readStaleResource<SessionGitBranches>(cacheKey) ?? null,
  );
  const [loading, setLoading] = useState(() =>
    readStaleResource<SessionGitBranches>(cacheKey) === undefined,
  );
  const [switching, setSwitching] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [switchError, setSwitchError] = useState<string | null>(null);
  const [mergeOutcome, setMergeOutcome] = useState<string | null>(null);
  const generation = useRef(0);
  const mutating = useRef(false);

  
  
  const subscribeMounted = useCallback(
    () => () => {
      generation.current++;
    },
    [],
  );
  useSyncExternalStore(
    subscribeMounted,
    branchSubscriptionSnapshot,
    branchSubscriptionSnapshot,
  );

  
  
  const closeWhileDisabled = useCallback(() => {
    if (disabled && open) close();
    return noopRelease;
  }, [disabled, open, close]);
  useSyncExternalStore(
    closeWhileDisabled,
    branchSubscriptionSnapshot,
    branchSubscriptionSnapshot,
  );
  const honorOpenRequest = useCallback(() => {
    if (!openRequest || lastOpenRequest.current === openRequest)
      return noopRelease;
    lastOpenRequest.current = openRequest;
    
    if (!open && !disabled && !switching) trigger.current?.click();
    return noopRelease;
  }, [openRequest, open, disabled, switching]);
  useSyncExternalStore(
    honorOpenRequest,
    branchSubscriptionSnapshot,
    branchSubscriptionSnapshot,
  );

  
  
  const subscribeBranchData = useCallback(() => {
    if (!open) return noopRelease;
    let active = true;
    setQuery("");
    setLimits({ local: PAGE_SIZE, remote: PAGE_SIZE });
    const cached = readStaleResource<SessionGitBranches>(cacheKey);
    setData(cached ?? null);
    setLoading(cached === undefined);
    setError(null);
    void fetchStaleResource(cacheKey, () =>
      agentRuntimeApi.listSessionBranches(sessionId, rootId),
    )
      .then((result) => {
        if (active) setData(result);
      })
      .catch((err: unknown) => {
        if (active) setError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [open, sessionId, rootId, cacheKey]);
  useSyncExternalStore(
    subscribeBranchData,
    branchSubscriptionSnapshot,
    branchSubscriptionSnapshot,
  );

  async function select(name: string | null) {
    if (!name || disabled || mutating.current) return;
    
    const remote =
      data?.remoteBranches?.find((item) => item.name === name) ?? null;
    const option = remote
      ? null
      : data?.branches.find((item) => item.name === name);
    if (!remote && (!option || option.occupied)) return;
    if (!remote && name === data?.current) {
      close();
      return;
    }
    const transferChanges = Boolean(data?.dirtyFileCount);
    if (
      transferChanges &&
      !window.confirm(
        remote
          ? zh
            ? `当前有 ${data?.dirtyFileCount} 个未提交文件。是否将它们带到从“${remote.name}”签出的本地分支“${remote.branch}”？`
            : `There are ${data?.dirtyFileCount} uncommitted files. Carry them onto “${remote.branch}”, checked out from “${remote.name}”?`
          : zh
            ? `当前有 ${data?.dirtyFileCount} 个未提交文件。是否将这些改动转移到分支“${name}”？`
            : `There are ${data?.dirtyFileCount} uncommitted files. Transfer them to “${name}”?`,
      )
    )
      return;
    close();
    const request = ++generation.current;
    mutating.current = true;
    setSwitching(true);
    setSwitchError(null);
    try {
      const result = await agentRuntimeApi.switchSessionBranch(
        sessionId,
        name,
        rootId,
        transferChanges,
        Boolean(remote),
      );
      if (request === generation.current) {
        writeStaleResource(cacheKey, result);
        setData(result);
        refreshWorkspace(sessionId, rootId);
        onSwitched();
      }
    } catch (err) {
      if (request === generation.current) {
        setSwitchError(err instanceof Error ? err.message : String(err));
        
        refreshWorkspace(sessionId, rootId);
        onSwitched();
      }
    } finally {
      mutating.current = false;
      if (request === generation.current) setSwitching(false);
    }
  }

  function branchUpstreamLinked(result: SessionGitBranches) {
    writeStaleResource(cacheKey, result);
    setData(result);
    setUpstreamFor(null);
    refreshWorkspace(sessionId, rootId);
    onSwitched();
  }

  
  function branchCreated(result: SessionGitBranches) {
    writeStaleResource(cacheKey, result);
    setData(result);
    setCreateFrom(null);
    refreshWorkspace(sessionId, rootId);
    close();
    onSwitched();
  }

  

  async function mergeBranch(source: string) {
    if (disabled || mutating.current) return;
    const target = data?.current;
    if (!target || target === source) return;
    if (data?.dirtyFileCount) {
      setSwitchError(
        zh
          ? "工作区有未提交的改动，请先提交后再合并分支。"
          : "Commit uncommitted changes before merging branches.",
      );
      return;
    }
    const request = ++generation.current;
    mutating.current = true;
    setSwitching(true);
    setSwitchError(null);
    try {
      const result = await agentRuntimeApi.mergeSessionBranch(
        sessionId,
        source,
        rootId,
      );
      if (request !== generation.current) return;
      writeStaleResource(cacheKey, result);
      setData(result);
      refreshWorkspace(sessionId, rootId);
      onSwitched();
      const merged = result.merged;
      if (merged.status === "conflicted")
        setSwitchError(
          zh
            ? `已将 ${source} 合并到 ${target}，但存在 ${merged.files.length} 个冲突文件：\n${merged.files
                .slice(0, 20)
                .join("\n")}\n冲突标记保留在工作区，解决后提交即可。`
            : `Merged ${source} into ${target} with ${merged.files.length} conflicting files:\n${merged.files
                .slice(0, 20)
                .join("\n")}`,
        );
      else
        setMergeOutcome(
          merged.status === "merged"
            ? zh
              ? `已将 ${source} 合并到 ${target}`
              : `Merged ${source} into ${target}`
            : zh
              ? `${source} 已包含在 ${target} 中`
              : `${source} is already part of ${target}`,
        );
    } catch (err) {
      if (request === generation.current)
        setSwitchError(err instanceof Error ? err.message : String(err));
    } finally {
      mutating.current = false;
      if (request === generation.current) setSwitching(false);
    }
  }

  const headingId = useId();
  
  const search = query.trim().toLocaleLowerCase();
  const indexed = useMemo(() => {
    const rank = (item: { name: string; current: boolean }) =>
      item.name === "main" || item.name === "master" ? 0 : item.current ? 1 : 2;
    return {
      local: [...(data?.branches ?? [])]
        .sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name))
        .map((item) => ({ item, hay: item.name.toLocaleLowerCase() })),
      remote: [...(data?.remoteBranches ?? [])]
        .sort((a, b) => a.name.localeCompare(b.name))
        .map((item) => ({ item, hay: `${item.name} ${item.branch}`.toLocaleLowerCase() })),
    };
  }, [data]);
  const localBranches = useMemo(
    () => indexed.local.filter((entry) => entry.hay.includes(search)).map((entry) => entry.item),
    [indexed, search],
  );
  const remoteBranches = useMemo(
    () => indexed.remote.filter((entry) => entry.hay.includes(search)).map((entry) => entry.item),
    [indexed, search],
  );
  const visibleCount = localBranches.length + remoteBranches.length;
  const searchLabel = zh ? "搜索分支" : "Search branches";
  const loadMore = (event: UIEvent<HTMLDivElement>) => {
    const element = event.currentTarget;
    if (element.scrollTop + element.clientHeight < element.scrollHeight - 120) return;
    if (localBranches.length <= limits.local && remoteBranches.length <= limits.remote) return;
    setLimits((previous) => ({
      local: localBranches.length > previous.local ? previous.local + PAGE_SIZE : previous.local,
      remote: remoteBranches.length > previous.remote ? previous.remote + PAGE_SIZE : previous.remote,
    }));
  };
  return (
    <>
      <PopoverButton
        ref={trigger}
        className="ws-branch-trigger"
        disabled={disabled || switching}
        title={branch || "HEAD"}
        aria-label={`${zh ? "切换 Git 分支" : "Switch Git branch"}: ${branch || "HEAD"}`}
      >
        <span className="ws-branch-icon" aria-hidden="true">
          {switching ? (
            <LoadingIcon size={12} />
          ) : (
            <GitBranch size={12} />
          )}
        </span>
        <span className="ws-branch-label">{branch || "HEAD"}</span>
      </PopoverButton>
      <PopoverPanel
        onKeyDownCapture={(event) => {
          if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            close();
          }
        }}
        className="ws-branch-popover"
        anchor={{ to: "bottom start", gap: 6, padding: 8 }}
        focus
        role="dialog"
        aria-label={zh ? "切换 Git 分支" : "Switch Git branch"}
      >
        <Combobox
          value={data?.current ?? null}
          onChange={(name) => void select(name)}
          immediate
          disabled={disabled || switching}
        >
          <div className="ws-branch-dialog">
            <label className="ws-branch-search">
              <Search size={15} aria-hidden />
              <ComboboxInput
                autoFocus
                type="search"
                aria-label={searchLabel}
                placeholder={searchLabel}
                displayValue={() => query}
                onChange={(event) => {
                  setQuery(event.target.value);
                  
                  setLimits({ local: PAGE_SIZE, remote: PAGE_SIZE });
                }}
              />
            </label>
            <ComboboxOptions
              modal={false}
              static
              className="ws-branch-list"
              aria-label={zh ? "Git 分支" : "Git branches"}
              onScroll={loadMore}
            >
              {!loading && !error && localBranches.length > 0 && (
                <div
                  role="group"
                  aria-labelledby={`${headingId}-local`}
                  className="ws-branch-group"
                >
                  <p id={`${headingId}-local`} className="ws-branch-heading">
                    {zh ? "本地" : "Local"}
                  </p>
                  {localBranches.slice(0, limits.local).map((item) => (
                    <LocalBranchOption
                      key={item.name}
                      item={item}
                      zh={zh}
                      dirtyFileCount={data?.dirtyFileCount ?? 0}
                      currentBranch={data?.current ?? ""}
                      switching={switching}
                      onCheckout={(name) => void select(name)}
                      onMerge={(name) => void mergeBranch(name)}
                      onCreate={(name) => {
                        close();
                        setCreateFrom(name);
                      }}
                      onLinkUpstream={(name) => {
                        close();
                        setUpstreamFor(name);
                      }}
                    />
                  ))}
                </div>
              )}
              {!loading && !error && remoteBranches.length > 0 && (
                <div
                  role="group"
                  aria-labelledby={`${headingId}-remote`}
                  className="ws-branch-group"
                >
                  <p id={`${headingId}-remote`} className="ws-branch-heading">
                    {zh ? "远程" : "Remote"}
                  </p>
                  {remoteBranches.slice(0, limits.remote).map((item) => (
                    <ComboboxOption
                      key={item.name}
                      value={item.name}
                      aria-label={item.name}
                      aria-description={
                        zh
                          ? `签出为本地分支 ${item.branch}`
                          : `Checks out as local branch ${item.branch}`
                      }
                      disabled={switching}
                      className="ws-branch-option"
                    >
                      <Cloud
                        size={16}
                        className="ws-branch-option-icon"
                        aria-hidden
                      />
                      <span className="ws-branch-copy">
                        <span className="ws-branch-name" title={item.name}>
                          {item.name}
                        </span>
                      </span>
                    </ComboboxOption>
                  ))}
                </div>
              )}
            </ComboboxOptions>
            {loading ? (
              <p role="status" className="ws-branch-empty">
                {zh ? "加载分支…" : "Loading branches…"}
              </p>
            ) : error ? (
              <p role="alert" className="ws-branch-error">
                {error}
              </p>
            ) : (
              !visibleCount && (
                <p role="status" className="ws-branch-empty">
                  {data?.branches.length || data?.remoteBranches?.length
                    ? zh
                      ? "没有匹配的分支"
                      : "No matching branches"
                    : zh
                      ? "没有可切换的分支"
                      : "No branches to check out"}
                </p>
              )
            )}
          </div>
        </Combobox>
        {(data?.sync?.behind ?? 0) > 0 && (
          <div className="ws-branch-pull">
            <button
              type="button"
              onClick={() => {
                close();
                requestGitSync({ kind: "session", sessionId, rootId });
              }}
            >
              <ArrowDownToLine size={14} aria-hidden="true" />
              <span>
                {zh
                  ? `拉取 ${data?.sync?.behind} 个新提交`
                  : `Pull ${data?.sync?.behind} new commits`}
              </span>
            </button>
          </div>
        )}
      </PopoverPanel>
      {upstreamFor && (
        <BranchUpstreamDialog
          sessionId={sessionId}
          rootId={rootId}
          branch={upstreamFor}
          onClose={() => setUpstreamFor(null)}
          onLinked={branchUpstreamLinked}
        />
      )}
      {createFrom && (
        <BranchCreateDialog
          sessionId={sessionId}
          rootId={rootId}
          from={createFrom}
          onClose={() => setCreateFrom(null)}
          onCreated={branchCreated}
        />
      )}
      <AlertDialog open={switchError !== null} onClose={() => setSwitchError(null)}>
        <DialogContent size="md">
          <DialogTitle>
            {zh ? "分支操作需要处理" : "Branch action needs attention"}
          </DialogTitle>
            <DialogBody>
              <p role="alert" className="whitespace-pre-wrap break-words [overflow-wrap:anywhere]">{switchError}</p>
            </DialogBody>
            <DialogFooter>
              <Button autoFocus onClick={() => setSwitchError(null)}>
                {zh ? "知道了" : "OK"}
              </Button>
            </DialogFooter>
        </DialogContent>
      </AlertDialog>
      <AlertDialog
        open={mergeOutcome !== null}
        onClose={() => setMergeOutcome(null)}
      >
        <DialogContent size="md">
            <DialogTitle>{zh ? "分支合并结果" : "Merge result"}</DialogTitle>
            <DialogBody>
              <p role="status" className="flex items-center gap-2">
                <GitMerge size={14} aria-hidden />
                {mergeOutcome}
              </p>
            </DialogBody>
            <DialogFooter>
              <Button autoFocus onClick={() => setMergeOutcome(null)}>
                {zh ? "知道了" : "OK"}
              </Button>
            </DialogFooter>
        </DialogContent>
      </AlertDialog>
    </>
  );
}



function LocalBranchOption({
  item,
  zh,
  dirtyFileCount,
  currentBranch,
  switching,
  onCheckout,
  onMerge,
  onCreate,
  onLinkUpstream,
}: {
  item: {
    name: string;
    current: boolean;
    occupied: boolean;
    upstream?: string | null;
  };
  zh: boolean;
  dirtyFileCount: number;
  currentBranch: string;
  switching: boolean;
  onCheckout: (name: string) => void;
  onMerge: (name: string) => void;
  onCreate: (name: string) => void;
  onLinkUpstream: (name: string) => void;
}) {
  const canCheckout = !item.current && !item.occupied;
  
  
  const canMerge = !item.current && dirtyFileCount === 0;
  
  const description = [
    item.upstream
      ? zh
        ? `跟踪 ${item.upstream}`
        : `Tracks ${item.upstream}`
      : null,
    item.occupied ? (zh ? "已被工作树占用" : "In another worktree") : null,
  ].filter((part) => part !== null);
  const menu = useOptionalContextMenu(() => ({
    label: item.name,
    entries: [
      {
        type: "action",
        id: "create",
        label: zh
          ? `从 ${item.name} 创建并签出…`
          : `Create from ${item.name} and check out…`,
        run: () => onCreate(item.name),
      },
      
      ...(item.upstream
        ? []
        : [
            {
              type: "action" as const,
              id: "upstream",
              label: zh ? "关联远端…" : "Link a remote branch…",
              run: () => onLinkUpstream(item.name),
            },
          ]),
      { type: "separator" as const },
      {
        type: "action",
        id: "checkout",
        label: zh ? "签出此分支" : "Check out branch",
        disabled: !canCheckout,
        run: () => onCheckout(item.name),
      },
      {
        type: "action",
        id: "merge",
        label: zh
          ? `合并到 ${currentBranch || "当前分支"}`
          : `Merge into ${currentBranch || "current branch"}`,
        disabled: !canMerge,
        run: () => onMerge(item.name),
      },
    ],
  }));
  return (
    
    <div className="ws-branch-row">
      <ComboboxOption
        value={item.name}
        aria-label={item.name}
        aria-description={
          description.length ? description.join(zh ? "；" : "; ") : undefined
        }
        disabled={item.occupied || switching}
        className="ws-branch-option"
        onContextMenu={menu.onContextMenu}
        onKeyDown={menu.onKeyDown}
      >
        <GitBranch size={16} className="ws-branch-option-icon" aria-hidden />
        <span className="ws-branch-copy">
          <span className="ws-branch-name" title={item.name}>
            {item.name}
          </span>
          {item.upstream && (
            <small className="ws-branch-upstream" title={item.upstream}>
              {item.upstream}
            </small>
          )}
          {item.current && dirtyFileCount > 0 && (
            <small>
              {zh
                ? `未提交：${dirtyFileCount} 个文件`
                : `Uncommitted: ${dirtyFileCount} ${dirtyFileCount === 1 ? "file" : "files"}`}
            </small>
          )}
          {item.occupied && (
            <small>{zh ? "已被工作树占用" : "In another worktree"}</small>
          )}
        </span>
        {item.current && (
          <Check
            size={16}
            className="ws-branch-check"
            aria-label={zh ? "当前分支" : "Current branch"}
          />
        )}
      </ComboboxOption>
      { }
      {menu.openFromAnchor && (
        <button
          type="button"
          className="ws-branch-row-more"
          role="button"
          disabled={switching}
          aria-label={zh ? `${item.name} 分支操作` : `${item.name} branch actions`}
          aria-haspopup="menu"
          title={zh ? "从此分支创建新分支" : "Create a branch from this one"}
          onClick={(event) => menu.openFromAnchor?.(event.currentTarget)}
        >
          <MoreHorizontal size={14} aria-hidden="true" />
        </button>
      )}
    </div>
  );
}
