import { useCallback, useMemo, useRef, useState, useSyncExternalStore, type FormEvent } from "react";
import { listen } from "../../../shared/core/dom";
import { Magnetic } from "../../../shared/design/animateMotion";
import { useLocale } from "../../../shared/hooks/useLocale";
import { Button } from "../../../shared/ui/ui/Button";
import { useShellStore } from "../../../shared/state/shellStore";
import {
  FLOW_MESSAGE_MAX_ATTACHMENTS,
  type FlowMember,
  type FlowMessageAttachment,
  type FlowMessageOptions,
} from "../../../../../packages/contracts/flow";
import { MediaAttachment } from "../../media/MediaParts";
import { useMediaDraft } from "../../media/useMediaDraft";
import { flowWorkspaceScopeKey, useFlowStore } from "../data/flow-store";
import { IconClip, IconFile, IconSend, IconUndo, IconWorkspace, IconX } from "./flow-bits";
import { MentionEditor, type MentionEditorHandle } from "./MentionEditor";
import { qAvatarFill } from "./q-avatar/qAvatarMath";


const EMPTY_MEMBERS: readonly FlowMember[] = Object.freeze([]);


const noSnapshot = () => null;







export function Composer({
  channelId,
  defaultProjectId,
  placeholder,
  onSend,
}: {
  channelId: string;
  
  defaultProjectId: string;
  placeholder: string;
  onSend: (
    text: string,
    replyToThreadId?: string,
    options?: FlowMessageOptions,
    attachments?: FlowMessageAttachment[],
    projectId?: string,
  ) => void;
}) {
  const { t } = useLocale();
  const projects = useShellStore((s) => s.projects);
  
  const replyTo = useFlowStore((s) => s.replyTo);
  const channelKind = useFlowStore((s) => s.summaries[channelId]?.kind ?? s.channels[channelId]?.channel?.kind);
  const workspaceKey = flowWorkspaceScopeKey(replyTo ? { threadId: replyTo } : { channelId, channelKind });
  const targetProjectId = useFlowStore((s) => (workspaceKey ? s.scopeProjectByTarget[workspaceKey] ?? s.scopeProjectByChannel[channelId] ?? "" : ""));
  const setWorkspaceScope = useFlowStore((s) => s.setWorkspaceScope);
  const [scopeOpen, setScopeOpen] = useState(false);
  const scopeRef = useRef<HTMLDivElement>(null);
  
  const workspaceOptions = useMemo(() => {
    const list = projects.map((project) => ({ value: project.id, label: project.name }));
    return list.some((option) => option.value === defaultProjectId)
      ? list
      : [...list, { value: defaultProjectId, label: defaultProjectId }].filter((option) => option.value);
  }, [projects, defaultProjectId]);
  const targetLabel = targetProjectId
    ? workspaceOptions.find((option) => option.value === targetProjectId)?.label ?? targetProjectId
    : t("flowAutoRoute");
  
  
  
  const attachScopeMenu = useCallback((node: HTMLDivElement | null) => {
    if (!node) return;
    const stopPointer = listen(document, "pointerdown", (event) => {
      if (!scopeRef.current?.contains(event.target as Node)) setScopeOpen(false);
    });
    const stopKey = listen(document, "keydown", (event) => {
      if (event.key === "Escape") setScopeOpen(false);
    });
    return () => {
      stopPointer?.();
      stopKey?.();
    };
  }, []);
  const setReplyTo = useFlowStore((s) => s.setReplyTo);
  const replyTitle = useFlowStore((s) => (s.replyTo ? s.channels[channelId]?.threads[s.replyTo]?.title : undefined));
  const memberList = useFlowStore((s) => s.channels[channelId]?.members ?? EMPTY_MEMBERS);
  
  
  const directory = useFlowStore((s) => s.directory);
  const mentionMembers = useMemo(() => channelKind === "direct" && directory?.length
    ? directory.map((entry) => entry.member)
    : memberList, [channelKind, directory, memberList]);
  const sendFill = qAvatarFill(memberList[0]?.hue);
  const [text, setText] = useState("");
  const [mentionAgentIds, setMentionAgentIds] = useState<string[]>([]);
  const [dropping, setDropping] = useState(false);
  const editor = useRef<MentionEditorHandle>(null);
  const filePicker = useRef<HTMLInputElement>(null);
  
  const media = useMediaDraft(targetProjectId || defaultProjectId, undefined, `flow:${channelId}`);

  
  
  const subscribeReplyFocus = useCallback(() => {
    if (replyTo) editor.current?.focus();
    return () => {};
  }, [replyTo]);
  useSyncExternalStore(subscribeReplyFocus, noSnapshot, noSnapshot);

  const addFiles = (picked: FileList | readonly File[] | null) => {
    const all = picked ? Array.from(picked) : [];
    if (!all.length) return;
    media.add(all);
    editor.current?.focus();
  };

  const chooseWorkspace = (choice: string) => {
    const projectId = choice || defaultProjectId;
    if (projectId !== (targetProjectId || defaultProjectId) && media.items.length) {
      const files = media.items.map((item) => item.file);
      for (const item of media.items) media.remove(item.id);
      media.add(files, projectId);
    }
    setWorkspaceScope(workspaceKey, choice);
    setScopeOpen(false);
  };

  const ready = media.items.flatMap((item) =>
    item.asset ? [{ assetId: item.asset.id, ...(item.asset.projectId !== defaultProjectId ? { projectId: item.asset.projectId } : {}), name: item.asset.filename, mediaType: item.asset.mediaType, size: item.asset.size }] : [],
  );
  
  const runProjectId = targetProjectId || defaultProjectId;
  const canSend = !media.uploading && !media.blocked && Boolean(text.trim() || ready.length) && Boolean(runProjectId);

  const submit = (event?: FormEvent) => {
    event?.preventDefault();
    
    if (!canSend) return;
    
    const draft = editor.current?.draft() ?? { text, mentionAgentIds };
    const value = draft.text.trim();
    if (!value && !ready.length) return;
    const attachments: FlowMessageAttachment[] = ready;
    const mentions = draft.mentionAgentIds.length
      ? { mentionAgentIds: draft.mentionAgentIds }
      : undefined;
    const files = attachments.length ? attachments : undefined;
    const target = targetProjectId || undefined;
    
    if (target) onSend(value, replyTo ?? undefined, mentions, files, target);
    else onSend(value, replyTo ?? undefined, mentions, files);
    editor.current?.clear();
    setText("");
    setMentionAgentIds([]);
    
    media.detach();
    setReplyTo(null);
  };

  return (
    <form
      className="flow-composer"
      style={{ ["--flow-send-fill" as string]: sendFill }}
      onSubmit={submit}
      data-drop={dropping ? "" : undefined}
      onDragOver={(event) => {
        if (!event.dataTransfer.types.includes("Files")) return;
        event.preventDefault();
        setDropping(true);
      }}
      onDragLeave={() => setDropping(false)}
      onDrop={(event) => {
        if (!event.dataTransfer.files.length) return;
        event.preventDefault();
        setDropping(false);
        addFiles(event.dataTransfer.files);
      }}
    >
      <input
        ref={filePicker}
        type="file"
        multiple
        hidden
        onChange={(event) => {
          addFiles(event.target.files);
          
          event.target.value = "";
        }}
      />
      {workspaceOptions.length > 1 && (
        <div className="flow-scope" ref={scopeRef}>
          <button
            type="button"
            className="flow-scope-btn"
            aria-haspopup="listbox"
            aria-expanded={scopeOpen}
            aria-label={`${t("flowTargetWorkspace")}: ${targetLabel}`}
            {...(targetProjectId ? { "data-set": "" } : {})}
            onClick={() => setScopeOpen((open) => !open)}
          >
            <IconWorkspace />
            <span>{targetLabel}</span>
          </button>
          {scopeOpen && (
            <div className="flow-scope-menu" role="listbox" aria-label={t("flowTargetWorkspace")} ref={attachScopeMenu}>
              <button
                type="button"
                role="option"
                aria-selected={!targetProjectId}
                {...(!targetProjectId ? { "data-active": "" } : {})}
                onClick={() => chooseWorkspace("")}
              >
                {t("flowAutoRoute")}
              </button>
              {workspaceOptions.map((option) => (
                <button
                  key={option.value}
                  type="button"
                  role="option"
                  aria-selected={option.value === targetProjectId}
                  {...(option.value === targetProjectId ? { "data-active": "" } : {})}
                  onClick={() => chooseWorkspace(option.value)}
                >
                  {option.label}
                </button>
              ))}
            </div>
          )}
        </div>
      )}
      <div className="flow-cbox">
        {replyTo && (
          <div className="flow-rpv">
            <span className="to">
              <span>{t("flowReplyTo")}</span>
              <b>{replyTitle ?? replyTo}</b>
              <button type="button" aria-label={t("flowCancelReply")} onClick={() => setReplyTo(null)}>
                <IconX />
              </button>
            </span>
          </div>
        )}
        {media.items.length > 0 && (
          <div className="flow-media-draft">
            {media.items.map((item) =>
              
              item.error ? (
                <div key={item.id} className="flow-atts">
                  <span className="att" data-state="error" title={item.error}>
                    <IconFile />
                    <b>{item.file.name}</b>
                    <small>{t("flowAttachFailed")}</small>
                    <button type="button" onClick={() => media.retry(item.id)} aria-label={t("flowAttachRetry", { name: item.file.name })}>
                      <IconUndo />
                    </button>
                    <button type="button" onClick={() => media.remove(item.id)} aria-label={t("flowAttachRemove", { name: item.file.name })}>
                      <IconX />
                    </button>
                  </span>
                </div>
              ) : (
                <MediaAttachment
                  key={item.id}
                  id={item.asset?.id}
                  initialAsset={item.asset}
                  mediaType={item.file.type}
                  filename={item.file.name}
                  size={item.imageSize}
                  onRemove={() => media.remove(item.id)}
                />
              ),
            )}
          </div>
        )}
        {media.error && <p className="flow-att-err" role="alert">{media.error}</p>}
        {!runProjectId && <p className="flow-ms-note" role="status">{t("flowComposerNeedWorkspace")}</p>}
        <div className="flow-cin">
          <button
            type="button"
            className="flow-attach"
            aria-label={t("flowAttachFiles")}
            title={t("flowAttachFiles")}
            disabled={media.items.length >= FLOW_MESSAGE_MAX_ATTACHMENTS}
            onClick={() => filePicker.current?.click()}
          >
            <IconClip />
          </button>
          <MentionEditor
            ref={editor}
            members={mentionMembers}
            placeholder={placeholder}
            label={t("flowMessage")}
            onChange={(draft) => {
              setText(draft.text);
              setMentionAgentIds(draft.mentionAgentIds);
            }}
            onSubmit={() => submit()}
            onCancelReply={() => {
              if (replyTo) setReplyTo(null);
            }}
            onPasteFiles={addFiles}
          />
          <Magnetic strength={canSend ? 0.22 : 0} range={36} onlyOnHover className="flow-send-mag">
            <Button
              type="submit"
              variant="primary"
              size="md"
              iconOnly
              className="flow-send"
              aria-label={media.uploading ? t("flowAttachUploading") : t("flowSend")}
              disabled={!canSend}
            >
              <IconSend />
            </Button>
          </Magnetic>
        </div>
      </div>
    </form>
  );
}
