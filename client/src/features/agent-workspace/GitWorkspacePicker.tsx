import {
  useCallback,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type UIEvent,
} from "react";
import {
  Combobox,
  ComboboxInput,
  ComboboxOption,
  ComboboxOptions,
  type PopoverPanelProps,
} from "@headlessui/react";
import { Popover, PopoverButton, PopoverPanel } from "@/shared/ui/ui/Popover";
import { Tooltip } from "@/shared/ui/ui/Tooltip";
import { Check, ChevronDown, LoaderCircle, Search } from "@/shared/ui/icons";
import { GitBranch, GitFork } from "lucide-react";
import type { GitWorkspaceSelection } from "../../adapters/transport/agentRuntime";
import {
  projectApi,
  type GitWorkspaceSummary,
  type ProjectWorkspaceRoot,
} from "../../adapters/transport/project";
import { useLocale } from "../../shared/hooks/useLocale";
import "./agentControls.css";
import "./workspaceHill.css";
import {
  fetchStaleResource,
  readStaleResource,
} from "../../shared/lib/staleResource";
import { LoadingIcon } from "@/shared/ui/ui/LoadingIcon";

interface Props {
  projectId: string;
  rootId?: string;
  value: GitWorkspaceSelection;
  disabled: boolean;
  
  onChange: (selection: GitWorkspaceSelection, checkoutBranch?: string) => void;
  
  variant?: "chip" | "hill";
  
  panelAnchor?: PopoverPanelProps<"div">["anchor"];
}

type OptionGroup = "new" | "default" | "worktree" | "branch";

interface WorkspaceOption {
  id: string;
  label: string;
  detail: string;
  meta: string;
  group: OptionGroup;
  rootId: string;
  rootName: string;
  
  target?: string;
  checkoutBranch?: string;
  
  searchText: string;
}


const PAGE_SIZE = 60;

const noSnapshot = () => null;

interface WorkspaceSection {
  key: string;
  heading: string;
  items: WorkspaceOption[];
}

const summaryKey = (projectId: string, rootId: string) =>
  `git-workspace-picker:${projectId}:${rootId}`;
const inventoryKey = (projectId: string, rootId: string) =>
  `${summaryKey(projectId, rootId)}:inventory`;
const rootsKey = (projectId: string) => `git-workspace-roots:${projectId}`;

function selectionId(selection: GitWorkspaceSelection, activeRootId: string): string {
  const rootId = selection.rootId ?? activeRootId;
  if (selection.kind === "default") return `default:${rootId}`;
  if (selection.kind === "new-worktree") return `new:${rootId}`;
  return selection.kind === "branch"
    ? `branch:${rootId}:${selection.branch}`
    : `worktree:${rootId}:${selection.path}`;
}

function selectionOf(option: WorkspaceOption): GitWorkspaceSelection {
  if (option.group === "new") {
    return { kind: "new-worktree", rootId: option.rootId };
  }
  if (option.group === "default") return { kind: "default", rootId: option.rootId };
  if (option.group === "worktree") {
    return { kind: "worktree", path: option.target ?? "", rootId: option.rootId };
  }
  return { kind: "branch", branch: option.target ?? "", rootId: option.rootId };
}


function defaultBranch(summary: GitWorkspaceSummary): string | null {
  const worktree = summary.worktrees.find((item) => item.path === summary.defaultPath);
  return worktree && !worktree.detached ? worktree.branch : null;
}

export function GitWorkspacePicker(props: Props) {
  return (
    <Popover key={`${props.projectId}/${props.rootId ?? ""}`}>
      {({ open, close }) => (
        <GitWorkspacePickerContent {...props} open={open} close={close} />
      )}
    </Popover>
  );
}

function GitWorkspacePickerContent({
  projectId,
  rootId,
  value,
  disabled,
  onChange,
  variant = "chip",
  panelAnchor,
  open,
  close,
}: Props & { open: boolean; close: () => void }) {
  const { locale } = useLocale();
  const zh = locale === "zh";
  const isHill = variant === "hill";
  const [query, setQuery] = useState("");
  const [loading, setLoading] = useState(false);
  const [roots, setRoots] = useState<ProjectWorkspaceRoot[] | null>(
    () => readStaleResource<ProjectWorkspaceRoot[]>(rootsKey(projectId)) ?? null,
  );
  
  const activeRootId = rootId ?? roots?.[0]?.id ?? projectId;
  
  const [summaries, setSummaries] = useState<Record<string, GitWorkspaceSummary>>(() => {
    const cached =
      readStaleResource<GitWorkspaceSummary>(summaryKey(projectId, activeRootId)) ??
      readStaleResource<GitWorkspaceSummary>(inventoryKey(projectId, activeRootId));
    return cached ? { [activeRootId]: cached } : {};
  });
  const [unavailable, setUnavailable] = useState(false);
  
  const [settledRoots, setSettledRoots] = useState<string[]>([]);
  
  const [collapsedProjects, setCollapsedProjects] = useState<Record<string, boolean>>({});
  
  const [limits, setLimits] = useState<Record<string, number>>({});

  
  
  const lastOpen = useRef(open);
  if (lastOpen.current !== open) {
    lastOpen.current = open;
    if (open) setQuery("");
  }

  
  
  const subscribeRoots = useCallback(() => {
    let active = true;
    void fetchStaleResource(rootsKey(projectId), () =>
      projectApi.getWorkspace(projectId).then((workspace) => workspace.roots),
    )
      .then((listed) => {
        if (active) setRoots(listed);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [projectId]);
  useSyncExternalStore(subscribeRoots, noSnapshot, noSnapshot);

  
  
  const subscribeInventory = useCallback(() => {
    if (
      readStaleResource<GitWorkspaceSummary>(summaryKey(projectId, activeRootId)) ||
      readStaleResource<GitWorkspaceSummary>(inventoryKey(projectId, activeRootId))
    )
      return () => {};

    let active = true;
    void fetchStaleResource(inventoryKey(projectId, activeRootId), () =>
      projectApi.listGitWorkspaces(projectId, rootId, "inventory"),
    )
      .then((result) => {
        if (active)
          setSummaries((previous) => ({ ...previous, [activeRootId]: result }));
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [projectId, rootId, activeRootId]);
  useSyncExternalStore(subscribeInventory, noSnapshot, noSnapshot);

  
  const subscribeDisabledOpen = useCallback(() => {
    if (disabled && open) close();
    return () => {};
  }, [disabled, open, close]);
  useSyncExternalStore(subscribeDisabledOpen, noSnapshot, noSnapshot);

  
  
  const subscribeOpen = useCallback(() => {
    if (!open) return () => {};

    let active = true;
    const cachedRoots = readStaleResource<ProjectWorkspaceRoot[]>(
      rootsKey(projectId),
    );
    const cachedSummary = readStaleResource<GitWorkspaceSummary>(
      summaryKey(projectId, activeRootId),
    );
    setLoading(cachedSummary === undefined);
    setUnavailable(false);

    void (async () => {
      let listedRoots = cachedRoots ?? null;
      try {
        const workspace = await fetchStaleResource(rootsKey(projectId), () =>
          projectApi.getWorkspace(projectId).then((workspace) => workspace.roots),
        );
        listedRoots = workspace;
        if (active) setRoots(workspace);
      } catch {
        
      }
      const targets = (listedRoots ?? []).filter(
        (root) => root.status === "available",
      );
      const rootIds = targets.length
        ? targets.map((root) => root.id)
        : [activeRootId];
      const loaded = await Promise.all(
        rootIds.map(async (id) => {
          try {
            const summary = await fetchStaleResource(
              summaryKey(projectId, id),
              () => projectApi.listGitWorkspaces(projectId, id),
            );
            return [id, summary] as const;
          } catch {
            return [
              id,
              readStaleResource<GitWorkspaceSummary>(summaryKey(projectId, id)),
            ] as const;
          }
        }),
      );
      if (!active) return;
      setSummaries((previous) => {
        const next = { ...previous };
        for (const [id, summary] of loaded) if (summary) next[id] = summary;
        return next;
      });
      setSettledRoots(rootIds);
      const activeResult = loaded.find(([id]) => id === activeRootId);
      if (activeResult && !activeResult[1] && cachedSummary === undefined) {
        setUnavailable(true);
      }
      setLoading(false);
    })();

    return () => {
      active = false;
    };
  }, [open, projectId, activeRootId]);
  useSyncExternalStore(subscribeOpen, noSnapshot, noSnapshot);

  const rootList = useMemo<ProjectWorkspaceRoot[]>(() => {
    const listed = (roots ?? [])
      .filter((root) => root.status === "available")
      .filter(
        (root) =>
          summaries[root.id] !== undefined ||
          !settledRoots.includes(root.id) ||
          root.id === activeRootId,
      );
    if (listed.length) return listed;
    const summary = summaries[activeRootId];
    return [
      {
        id: activeRootId,
        name: projectId,
        path: summary?.defaultPath ?? "",
        status: "available",
      },
    ];
  }, [roots, summaries, settledRoots, activeRootId, projectId]);

  const multiRoot = rootList.length > 1;

  const options = useMemo<WorkspaceOption[]>(() => {
    const startRootName =
      rootList.find((root) => root.id === activeRootId)?.name ?? projectId;
    const list: Array<Omit<WorkspaceOption, "searchText">> = [
      {
        id: `new:${activeRootId}`,
        label: zh ? "新工作树上开始" : "Start in a new worktree",
        detail: zh ? "从当前 HEAD 创建，暂不创建分支" : "From current HEAD · no branch yet",
        
        meta: multiRoot ? startRootName : "",
        group: "new",
        rootId: activeRootId,
        rootName: startRootName,
      },
    ];
    for (const root of rootList) {
      const summary = summaries[root.id];
      const branch = summary ? defaultBranch(summary) : null;
      list.push({
        id: `default:${root.id}`,
        label: multiRoot
          ? zh
            ? "默认目录"
            : "Default directory"
          : zh
            ? "项目默认工作区"
            : "Project default",
        detail:
          summary?.defaultPath ??
          (zh ? "正在刷新工作区信息…" : "Refreshing workspace information…"),
        meta: [branch, zh ? "项目配置的默认目录" : "Project configured default"]
          .filter(Boolean)
          .join(" · "),
        group: "default",
        rootId: root.id,
        rootName: root.name,
      });
      if (!summary) continue;

      for (const worktree of summary.worktrees) {
        if (worktree.prunable || worktree.branch) continue;
        list.push({
          id: `worktree:${root.id}:${worktree.path}`,
          label: worktree.head.slice(0, 8),
          detail: worktree.path,
          meta: [
            worktree.primary
              ? zh
                ? "主工作树"
                : "Primary worktree"
              : zh
                ? "工作树"
                : "Worktree",
            zh ? "尚未创建分支" : "No branch yet",
            `HEAD ${worktree.head.slice(0, 8)}`,
            worktree.dirty ? (zh ? "有未提交修改" : "Dirty") : null,
          ]
            .filter(Boolean)
            .join(" · "),
          group: "worktree",
          rootId: root.id,
          rootName: root.name,
          target: worktree.path,
        });
      }

      for (const item of summary.branches) {
        list.push({
          id: `branch:${root.id}:${item.name}`,
          label: item.name,
          detail:
            item.checkedOutPath ??
            (zh ? "新会话将使用托管工作树" : "A managed worktree will be used"),
          meta: [
            item.checkedOutPath ? (zh ? "已检出" : "Checked out") : null,
            item.upstream ?? `HEAD ${item.head.slice(0, 8)}`,
          ]
            .filter(Boolean)
            .join(" · "),
          group: "branch",
          rootId: root.id,
          rootName: root.name,
          target: item.name,
        });
      }

      
      const local = new Set(summary.branches.map((item) => item.name));
      for (const remote of summary.remoteBranches ?? []) {
        if (local.has(remote.branch)) continue;
        list.push({
          id: `branch:${root.id}:${remote.name}`,
          label: remote.branch,
          detail: `${zh ? "远端分支" : "Remote branch"} · ${remote.name}`,
          meta: "",
          group: "branch",
          rootId: root.id,
          rootName: root.name,
          target: remote.name,
          checkoutBranch: remote.branch,
        });
      }
    }
    return list.map((option) => ({
      ...option,
      searchText:
        `${option.label} ${option.meta} ${option.detail} ${option.rootName}`.toLocaleLowerCase(),
    }));
  }, [activeRootId, multiRoot, rootList, summaries, zh]);

  const search = query.trim().toLocaleLowerCase();
  const sections = useMemo<WorkspaceSection[]>(() => {
    const visible = options.filter((option) => option.searchText.includes(search));
    const next: WorkspaceSection[] = [];
    const startRow = visible.find((option) => option.group === "new");
    if (startRow) next.push({ key: "new", heading: "", items: [startRow] });
    if (multiRoot) {
      for (const root of rootList) {
        const items = visible.filter(
          (option) => option.rootId === root.id && option.group !== "new",
        );
        if (!items.length) continue;
        next.push({
          key: root.id,
          heading: root.name,
          items,
        });
      }
      return next;
    }
    const headings: Record<Exclude<OptionGroup, "new">, string> = {
      default: zh ? "工作区" : "Workspace",
      worktree: zh ? "工作树" : "Worktrees",
      branch: zh ? "可用分支" : "Branches",
    };
    for (const group of ["default", "worktree", "branch"] as const) {
      const items = visible.filter((option) => option.group === group);
      if (items.length) next.push({ key: group, heading: headings[group], items });
    }
    return next;
  }, [options, search, rootList, multiRoot, zh]);

  if (unavailable) return null;
  const selectedId = selectionId(value, activeRootId);
  const selected = options.find((option) => option.id === selectedId);
  const currentProjectId = value.rootId ?? activeRootId;
  const selectedRoot = rootList.find((root) => root.id === currentProjectId);
  const loadMore = (event: UIEvent<HTMLDivElement>) => {
    const element = event.currentTarget;
    
    if (element.scrollTop + element.clientHeight < element.scrollHeight - 160) return;
    if (
      !sections.some((section) => section.items.length > (limits[section.key] ?? PAGE_SIZE))
    )
      return;
    setLimits((previous) => {
      const next = { ...previous };
      for (const section of sections) {
        const limit = previous[section.key] ?? PAGE_SIZE;
        if (section.items.length > limit) next[section.key] = limit + PAGE_SIZE;
      }
      return next;
    });
  };
  const label = !selected
    ? multiRoot && selectedRoot
      ? selectedRoot.name
      : zh
        ? "项目默认工作区"
        : "Project default"
    : selected.group === "default" && multiRoot
      ? (selectedRoot?.name ?? selected.label)
      : selected.label;
  const valueSummary = summaries[value.rootId ?? activeRootId];
  const currentBranch =
    value.kind === "default" && valueSummary
      ? defaultBranch(valueSummary)
      : null;
  const workspaceName = zh ? "Git 工作区" : "Git workspace";

  return (
    <>
      <Tooltip
        delay={400}
        content={<>{zh ? "选择新会话的工作区" : "Choose a workspace for this session"}</>}
      >
        <PopoverButton
          disabled={disabled}
          aria-label={currentBranch ? `${workspaceName} · ${currentBranch}` : workspaceName}
          className={
            isHill
              ? "workspace-hill"
              : "agent-dock-composer-chip agent-mode-trigger"
          }
        >
          {loading ? (
            <LoadingIcon size={isHill ? 13 : 11} aria-hidden />
          ) : (
            <GitBranch size={isHill ? 13 : 11} aria-hidden />
          )}
          <span className="git-workspace-trigger-label">{label}</span>
          {currentBranch && (
            <span className="git-workspace-trigger-branch">{currentBranch}</span>
          )}
        </PopoverButton>
      </Tooltip>
      <PopoverPanel
        anchor={
          panelAnchor ??
          (isHill
            ? { to: "bottom start", gap: 10, padding: 8 }
            : { to: "top end", gap: 8, padding: 8 })
        }
        focus
        role="dialog"
        aria-label={zh ? "Git 工作区" : "Git workspace"}
        className="git-workspace-popover"
        onKeyDownCapture={(event) => {
          if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            close();
          }
        }}
      >
        <Combobox
          value={selectedId}
          onChange={(id) => {
            const option = options.find((item) => item.id === id);
            if (!option || disabled) return;
            close();
            const selection = selectionOf(option);
            if (option.checkoutBranch) onChange(selection, option.checkoutBranch);
            else onChange(selection);
          }}
          immediate
          disabled={disabled}
        >
          <div className="git-workspace-search">
            <Search size={15} aria-hidden />
            <ComboboxInput
              autoFocus
              type="search"
              aria-label={zh ? "搜索工作区" : "Search workspaces"}
              placeholder={zh ? "搜索工作区或分支" : "Search workspaces or branches"}
              displayValue={() => query}
              onChange={(event) => {
                setQuery(event.target.value);
                
                setLimits({});
              }}
            />
          </div>
          <ComboboxOptions
            static
            modal={false}
            aria-label={zh ? "工作区选项" : "Workspace options"}
            className="git-workspace-list"
            onScroll={loadMore}
          >
            {sections.map((section) => {
              const collapsible = multiRoot && section.key !== "new";
              const collapsed =
                collapsible &&
                !search &&
                (collapsedProjects[section.key] ?? section.key !== currentProjectId);
              return (
                <div key={section.key} className="git-workspace-group" role="presentation">
                  {section.heading &&
                    (collapsible ? (
                      <button
                        type="button"
                        
                        role="button"
                        className="git-workspace-heading git-workspace-heading-toggle"
                        aria-expanded={!collapsed}
                        
                        onMouseDown={(event) => event.preventDefault()}
                        onClick={() =>
                          
                          setCollapsedProjects((previous) => ({
                            ...previous,
                            [section.key]: !collapsed,
                          }))
                        }
                      >
                        <ChevronDown size={12} aria-hidden />
                        <span>{section.heading}</span>{" "}
                        <span className="git-workspace-heading-count">
                          {section.items.length}
                        </span>
                      </button>
                    ) : (
                      <p className="git-workspace-heading">{section.heading}</p>
                    ))}
                  {!collapsed &&
                    section.items
                      .slice(0, limits[section.key] ?? PAGE_SIZE)
                      .map((option) => (
                      <ComboboxOption
                        key={option.id}
                        value={option.id}
                        aria-label={multiRoot ? `${option.rootName} · ${option.label}` : option.label}
                        className="git-workspace-option"
                      >
                        {({ selected: isSelected }) => (
                          <>
                            {option.group === "new" ? (
                              <GitFork size={16} aria-hidden className="git-workspace-option-icon" />
                            ) : (
                              <GitBranch size={16} aria-hidden className="git-workspace-option-icon" />
                            )}
                            <span className="git-workspace-option-copy">
                              <span className="git-workspace-option-label" title={option.label}>
                                {option.label}
                              </span>
                              <small title={option.detail}>{option.detail}</small>
                              {option.meta && <small>{option.meta}</small>}
                            </span>
                            {isSelected && (
                              <Check
                                size={16}
                                aria-label={zh ? "当前选择" : "Selected"}
                                className="git-workspace-check"
                              />
                            )}
                          </>
                        )}
                      </ComboboxOption>
                    ))}
                </div>
              );
            })}
          </ComboboxOptions>
          {loading && (
            <p role="status" className="git-workspace-empty">
              {zh ? "正在刷新工作区信息…" : "Refreshing workspace information…"}
            </p>
          )}
          {!sections.length && !loading && (
            <p role="status" className="git-workspace-empty">
              {zh ? "没有匹配的工作区" : "No matching workspaces"}
            </p>
          )}
        </Combobox>
      </PopoverPanel>
    </>
  );
}
