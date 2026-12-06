import { useCallback, useRef, useState, useSyncExternalStore } from "react";
import { Link } from "react-router-dom";
import {
  Combobox,
  ComboboxInput,
  ComboboxOption,
  ComboboxOptions,
  Radio,
  RadioGroup,
} from "@headlessui/react";
import {
  Popover,
  PopoverButton,
  PopoverPanel,
} from "@/shared/ui/ui/Popover";
import { OverlayStateObserver } from "@/shared/ui/ui/OverlayStateObserver";
import {
  Check,
  Bot,
  Paperclip,
  ArrowLeft,
  FileText,
  Plus,
  PanelRightOpen,
  Sparkles,
  Zap,
} from "@/shared/ui/icons";
import { Plug } from "lucide-react";
import {
  agentRuntimeApi,
  type AgentSessionMode,
  type TurnReference,
  type TurnReferenceOption,
} from "../../adapters/transport/agentRuntime";
import { useLocale } from "../../shared/hooks/useLocale";
import { FileTypeIcon } from "./FileTypeIcon";

const contextTypes = [
  { id: "subagent", zh: "自定义子代理", en: "Custom subagent", Icon: Bot },
  { id: "skill", zh: "技能", en: "Skill", Icon: Sparkles },
  { id: "mcp", zh: "MCP 服务", en: "MCP server", Icon: Plug },
  { id: "file", zh: "项目文件", en: "Project file", Icon: FileText },
] as const;


const noSnapshot = () => null;
const noopRelease = () => {};

interface Props {
  projectId: string;
  sessionId?: string;
  backendId: string;
  references: TurnReference[];
  onChange: (references: TurnReference[]) => void;
  disabled: boolean;
  allowSubagents?: boolean;
  onOpen: () => void;
  onOpenChange?: (open: boolean) => void;
  onAttachFiles?: (files: File[]) => void;
  onOpenSideChat?: () => void;
  mode?: AgentSessionMode | "plan_node";
  
  modePending?: AgentSessionMode | null;
  
  modeDeferred?: boolean;
  modeDisabled?: boolean;
  onModeChange?: (mode: AgentSessionMode) => void;
}

export function ComposerContextPicker(props: Props) {
  return (
    <Popover
      key={`${props.projectId}:${props.sessionId ?? ""}:${props.backendId}`}
    >
      {({ open, close }) => (
        <ContextPickerContent {...props} open={open} close={close} />
      )}
    </Popover>
  );
}

function ContextPickerContent({
  projectId,
  sessionId,
  backendId,
  references,
  onChange,
  disabled,
  allowSubagents = true,
  onOpen,
  onOpenChange,
  onAttachFiles,
  onOpenSideChat,
  mode,
  modePending = null,
  modeDeferred = false,
  modeDisabled = false,
  onModeChange,
  open,
  close,
}: Props & { open: boolean; close: () => void }) {
  const { locale, t } = useLocale(),
    zh = locale === "zh";
  const attachmentInput = useRef<HTMLInputElement>(null);
  const hasModes = backendId === "native" && Boolean(mode && onModeChange);
  const unified = Boolean(onAttachFiles || hasModes);
  const selectedMode = mode === "plan" || mode === "plan_node" ? "chat" : mode;
  
  const shownMode = modePending ?? selectedMode;
  const modeNote = modePending
    ? zh
      ? "下条消息生效 · 切换会重置上下文缓存"
      : "Starts with your next message · resets the context cache"
    : modeDeferred
      ? zh
        ? "切换后下条消息生效 · 会重置上下文缓存"
        : "A switch starts with your next message · resets the context cache"
      : undefined;
  const modeOptions: ReadonlyArray<{
    id: Exclude<AgentSessionMode, "plan">;
    label: string;
  }> = [
    { id: "chat", label: "Auto" },
    { id: "goal", label: "Goal" },
    { id: "super", label: "Super" },
  ];
  const modeLabel = (value: AgentSessionMode | "plan_node" | null | undefined) =>
    modeOptions.find((option) => option.id === value)?.label ??
    (zh ? "计划节点" : "Plan node");
  const [kind, setKind] = useState<TurnReference["kind"] | null>(null);
  const returnFocusTo = useRef<TurnReference["kind"] | null>(null);
  const [search, setSearch] = useState("");
  const [options, setOptions] = useState<TurnReferenceOption[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  







  const fetchTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const fetchGeneration = useRef(0);
  const cancelOptionsFetch = useCallback(() => {
    fetchGeneration.current += 1;
    if (fetchTimer.current !== null) {
      clearTimeout(fetchTimer.current);
      fetchTimer.current = null;
    }
  }, []);
  const loadOptions = useCallback(
    (nextKind: TurnReference["kind"], nextSearch: string) => {
      cancelOptionsFetch();
      setOptions([]);
      setLoading(true);
      setError("");
      const generation = fetchGeneration.current;
      fetchTimer.current = setTimeout(
        () => {
          fetchTimer.current = null;
          void agentRuntimeApi
            .listReferenceOptions(projectId, nextKind, nextSearch, sessionId)
            .then((result) => {
              if (fetchGeneration.current === generation)
                setOptions(result.items);
            })
            .catch((err) => {
              if (fetchGeneration.current === generation)
                setError(err instanceof Error ? err.message : String(err));
            })
            .finally(() => {
              if (fetchGeneration.current === generation) setLoading(false);
            });
        },
        nextSearch ? 150 : 0,
      );
    },
    [cancelOptionsFetch, projectId, sessionId],
  );
  const attachOptionsLifecycle = useCallback(
    (node: HTMLDivElement | null) => {
      if (!node) return undefined;
      return cancelOptionsFetch;
    },
    [cancelOptionsFetch],
  );

  
  
  const closeWhileDisabled = useCallback(() => {
    if (open && disabled) close();
    return noopRelease;
  }, [disabled, open, close]);
  useSyncExternalStore(closeWhileDisabled, noSnapshot, noSnapshot);

  



  const attachTypeButton = (
    id: TurnReference["kind"],
    button: HTMLButtonElement | null,
  ) => {
    if (!button || returnFocusTo.current !== id) return;
    returnFocusTo.current = null;
    button.focus({ preventScroll: true });
  };
  const selectedType = contextTypes.find((type) => type.id === kind);
  return (
    <>
      {onAttachFiles && (
        <input
          ref={attachmentInput}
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
      <OverlayStateObserver
        open={open}
        onOpenChange={(next) => {
          
          returnFocusTo.current = null;
          cancelOptionsFetch();
          onOpenChange?.(next);
          if (next) {
            onOpen();
            setKind(null);
            setSearch("");
            setError("");
          }
        }}
      />
      <PopoverButton
        disabled={disabled}
        aria-label={
          unified
            ? zh
              ? "添加附件、上下文或切换模式"
              : "Add attachments, context or change mode"
            : zh
              ? "添加上下文"
              : "Add context"
        }
        aria-description={
          hasModes
            ? `${zh ? "当前模式：" : "Current mode: "}${modeLabel(mode === "plan_node" ? "plan_node" : shownMode)}${modeNote ? ` · ${modeNote}` : ""}`
            : undefined
        }
        data-side-chat-trigger={onOpenSideChat ? "true" : undefined}
        className="agent-dock-composer-chip inline-flex size-7 shrink-0 items-center justify-center rounded-full"
      >
        <Plus size={16} aria-hidden="true" />
      </PopoverButton>
      <PopoverPanel
        onKeyDownCapture={(event) => {
          if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            close();
          }
        }}
        focus
        anchor={{ to: "top start", gap: 8, padding: 8 }}
        className="session-context-picker"
      >
        {kind ? (
          <Combobox
            key={kind}
            value={null as TurnReferenceOption | null}
            immediate
              onChange={(ref) => {
              if (
                !ref ||
                disabled ||
                references.length >= 20 ||
                references.some(
                  (item) => item.kind === ref.kind && item.id === ref.id,
                )
              )
                return;
              onChange([
                ...references,
                { kind: ref.kind, id: ref.id, label: ref.label },
              ]);
              close();
            }}
          >
            <div
              className="session-context-picker-heading"
              ref={attachOptionsLifecycle}
            >
              <button
                type="button"
                aria-label={zh ? "返回上下文类型" : "Back to context types"}
                onClick={() => {
                  returnFocusTo.current = kind;
                  cancelOptionsFetch();
                  setKind(null);
                  setSearch("");
                }}
              >
                <ArrowLeft size={14} />
              </button>
              <span>{zh ? selectedType?.zh : selectedType?.en}</span>
            </div>
            <ComboboxInput
              autoFocus
              aria-label={zh ? "搜索上下文" : "Search context"}
              placeholder={
                kind === "file"
                  ? zh
                    ? "搜索文件名或路径…"
                    : "Search file name or path…"
                  : zh
                    ? "搜索名称…"
                    : "Search by name…"
              }
              displayValue={() => search}
              onChange={(event) => {
                const value = event.target.value;
                setSearch(value);
                loadOptions(kind, value);
              }}
              className="session-context-picker-search"
            />
            <ComboboxOptions
            modal={false}
              static
              aria-label={zh ? "上下文" : "Context"}
              className="session-context-picker-results"
            >
              {options.map((ref) => {
                const added = references.some(
                  (item) => item.kind === ref.kind && item.id === ref.id,
                );
                return (
                  <ComboboxOption
                    value={ref}
                    key={ref.id}
                    className="session-context-picker-option data-focus:bg-muted data-disabled:opacity-50"
                    disabled={added || references.length >= 20}
                  >
                    {ref.kind === "file" && (
                      <FileTypeIcon path={ref.id} size={16} />
                    )}
                    <span className="session-context-picker-option-label">
                      {ref.label ?? ref.id}
                    </span>
                    {ref.kind === "file" && ref.recent && (
                      <small className="session-context-picker-recent">
                        {zh ? "近期访问" : "Recent"}
                      </small>
                    )}
                    {(added || (ref.label && ref.label !== ref.id)) && (
                      <small>
                        {added ? (zh ? "已添加" : "Added") : ref.kind === "subagent" ? ref.description : ref.id}
                      </small>
                    )}
                  </ComboboxOption>
                );
              })}
            </ComboboxOptions>
            {loading && <p role="status">{zh ? "正在加载…" : "Loading…"}</p>}
            {!loading && error && <p role="alert">{error}</p>}
            {!loading && !error && !options.length && (
              <p role="status">{kind === "subagent" && !search ? (zh ? "还没有可用的自定义子代理" : "No custom subagents available") : (zh ? "没有匹配项" : "No matches")}</p>
            )}
            {kind === "subagent" && <div className="border-t border-border px-3 py-2 text-xs text-muted-foreground">
              <p>{zh ? "未选择时由主代理自动配置，可选择多个。" : "Automatic configuration when none are selected. Multiple selections are supported."}</p>
              <Link to="/settings?section=subagents" onClick={() => close()} className="mt-2 inline-block text-primary underline underline-offset-4">{zh ? "管理自定义子代理" : "Manage custom subagents"}</Link>
            </div>}
            {references.length >= 20 && (
              <p role="status">
                {zh ? "最多添加 20 个上下文" : "Up to 20 references"}
              </p>
            )}
          </Combobox>
        ) : (
          <>
            {onOpenSideChat && sessionId && (
              <button
                type="button"
                className="session-context-picker-option session-context-picker-option--featured"
                onClick={() => {
                  close();
                  onOpenSideChat();
                }}
              >
                <PanelRightOpen size={15} aria-hidden="true" />
                <span>
                  {t("sideChatMenuLabel")}
                  <small>{t("sideChatMenuDescription")}</small>
                </span>
              </button>
            )}
            {onAttachFiles && (
              <button
                type="button"
                className="session-context-picker-option"
                onClick={() => {
                  attachmentInput.current?.click();
                  close();
                }}
              >
                <Paperclip size={15} aria-hidden="true" />
                <span>
                  {zh ? "添加附件" : "Attach files"}
                  <small>
                    {zh
                      ? "图片、音频、视频、PDF 或文件"
                      : "Images, audio, video, PDFs or files"}
                  </small>
                </span>
              </button>
            )}
            <div className="session-context-picker-heading">
              {zh ? "添加上下文" : "Add context"}
            </div>
            {contextTypes
              .filter(item => allowSubagents || item.id !== "subagent")
              .map(({ id, Icon, ...labels }) => {
                const unavailable =
                  backendId !== "native" && (id === "skill" || id === "mcp" || id === "subagent");
                return (
                  <button
                    type="button"
                    key={id}
                    ref={(button) => attachTypeButton(id, button)}
                    disabled={unavailable}
                    className="session-context-picker-option"
                    onClick={() => {
                      setKind(id);
                      loadOptions(id, search);
                    }}
                  >
                    <Icon size={15} />
                    <span>
                      {zh ? labels.zh : labels.en}
                      {unavailable && (
                        <small>
                          {zh
                            ? "由此后端的原生配置管理"
                            : "Managed by this backend"}
                        </small>
                      )}
                    </span>
                  </button>
                );
              })}
            {hasModes && (
              <RadioGroup
                value={mode === "plan_node" ? "chat" : shownMode}
                disabled={disabled || modeDisabled || mode === "plan_node"}
                onChange={(id: AgentSessionMode) => {
                  close();
                  if (id !== shownMode) onModeChange?.(id);
                }}
                className="session-composer-mode-group"
                aria-label={zh ? "工作模式" : "Work mode"}
              >
                <div className="session-context-picker-heading">
                  {zh ? "工作模式" : "Work mode"}
                </div>
                <div className="session-composer-mode-toggle">
                {modeOptions.map(({ id, label }) => (
                  <Radio
                    as="button"
                    type="button"
                    key={id}
                    value={id}
                    aria-label={label}
                    className="session-composer-mode-option"
                    data-mode={id}
                  >
                    {id === "super" && <Zap size={14} className="shrink-0" aria-hidden="true" />}
                    <span>{label}</span>
                  </Radio>
                ))}
                </div>
                {modeNote && (
                  <p className="session-composer-mode-hint">{modeNote}</p>
                )}
              </RadioGroup>
            )}
            {error && (
              <p role="alert" className="px-3 py-2 text-xs text-destructive">
                {error}
              </p>
            )}
          </>
        )}
      </PopoverPanel>
    </>
  );
}
