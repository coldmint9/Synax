import { MediaParts } from "../media/MediaParts";
import type { RuntimeContentPart } from "../../adapters/transport/runtimeMedia";
import { memo, useCallback, useMemo, useRef, useState } from "react";
import { Button } from "@/shared/ui/ui/Button";
import { useLocale } from "../../shared/hooks/useLocale";
import { useShellStore } from "../../shared/state/shellStore";
import { MessageActionToolbar } from "./MessageActionToolbar";
import { useSessionHistory } from "./SessionHistoryContext";
import { TextAttachmentCard } from "./TextAttachmentCard";
import { QuickActionChip } from "../quick-actions/QuickActionChip";
import { quickActionForPart } from "../quick-actions/quickActions";
import { MessageReferences } from "./MessageReferences";
import type { TurnReference } from "../../adapters/transport/agentRuntime";
interface Props {
  content: string;
  contentParts?: RuntimeContentPart[];
  references?: TurnReference[];
  messageId?: string;
}

function fitEditor(node: HTMLTextAreaElement) {
  node.style.height = "auto";
  node.style.height = `${Math.min(node.scrollHeight, 400)}px`;
}
export const UserMessageBlock = memo(function UserMessageBlock({
  content,
  contentParts,
  references,
  messageId,
}: Props) {
  const { locale } = useLocale(),
    zh = locale === "zh";
  const userMessageFontWeight = useShellStore(
    (state) => state.preferences.userMessageFontWeight,
  );
  const history = useSessionHistory();
  const { messageText, attachments, quickActions } = useMemo(() => {
    const attached = contentParts?.filter(
      (part): part is Extract<RuntimeContentPart, { type: "text" }> & { attachmentName: string } =>
        part.type === "text" && Boolean(part.attachmentName),
    ) ?? [];
    
    const quickActions: { part: typeof attached[number]; action: ReturnType<typeof quickActionForPart> }[] = [];
    const attachments: typeof attached = [];
    for (const part of attached) {
      const action = quickActionForPart(part.quickActionId, part.attachmentName);
      if (action) quickActions.push({ part, action });
      else attachments.push(part);
    }
    return {
      quickActions,
      attachments,
      messageText: attached.length
        ? contentParts!.filter((part) => part.type === "text" && !part.attachmentName)
          .map((part) => part.type === "text" ? part.text : "").join("\n")
        : content,
    };
  }, [content, contentParts]);
  const quickActionChips = quickActions.length ? (
    <div className="flex flex-wrap items-start gap-1.5">
      {quickActions.map(({ part, action }, index) => (
        <QuickActionChip
          key={`${index}-${part.attachmentName}`}
          action={action}
          title={action?.title[locale] ?? part.attachmentName.replace(/\.md$/i, "")}
          locale={locale}
        />
      ))}
    </div>
  ) : null;
  const attachmentCards = attachments.map((part, index) => (
    <TextAttachmentCard key={`${index}-${part.attachmentName}`} name={part.attachmentName} text={part.text} />
  ));
  const [editing, setEditing] = useState(false),
    [draft, setDraft] = useState(messageText),
    [saving, setSaving] = useState(false);
  const isComposingRef = useRef(false);
  const suppressEnterRef = useRef(false);
  
  
  const attachEditor = useCallback((node: HTMLTextAreaElement | null) => {
    if (node) fitEditor(node);
  }, []);
  const save = async () => {
    if (
      !history ||
      history.canEditMessages === false ||
      !messageId ||
      saving ||
      !draft.trim()
    )
      return;
    setSaving(true);
    try {
      if (await history.edit(messageId, draft)) setEditing(false);
    } finally {
      setSaving(false);
    }
  };
  const handleEditorKeyDown = (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (
      isComposingRef.current ||
      suppressEnterRef.current ||
      event.nativeEvent.isComposing ||
      event.keyCode === 229
    )
      return;
    if (event.key === "Escape" && !saving) {
      event.preventDefault();
      setEditing(false);
      return;
    }
    if (event.key !== "Enter" || event.shiftKey) return;
    event.preventDefault();
    void save();
  };
  const disabledReason =
    history?.editReason(messageId) ?? (!history ? (zh ? "会话尚未加载" : "Conversation is not loaded") : null);
  
  
  const canEdit =
    history !== null &&
    history.canEditMessages !== false &&
    history.settled === true;
  return (
    <div className="flex justify-end">
      {editing && history?.canEditMessages !== false ? (
        <div className="message-inline-editor">
          {quickActionChips}
          {attachmentCards}
          <MessageReferences references={references} />
          <textarea
            ref={attachEditor}
            autoFocus
            value={draft}
            aria-label={zh ? "编辑已发送消息" : "Edit sent message"}
            disabled={saving}
            aria-keyshortcuts="Enter"
            onChange={(e) => {
              setDraft(e.target.value);
              fitEditor(e.target);
            }}
            onKeyDown={handleEditorKeyDown}
            onCompositionStart={() => {
              isComposingRef.current = true;
            }}
            onCompositionEnd={() => {
              isComposingRef.current = false;
              suppressEnterRef.current = true;
              window.setTimeout(() => {
                suppressEnterRef.current = false;
              }, 20);
            }}
          />
          <MediaParts parts={contentParts?.filter((p) => p.type !== "text")} />
          <div className="message-inline-editor-footer">
            <span className="message-inline-editor-hint" role={history?.error ? "alert" : undefined}>
              {history?.error || (zh
                ? "重新发送将替换此消息并删除后续对话，工作区文件保持不变"
                : "Resending replaces this message and removes later conversation. Workspace files stay unchanged.")}
            </span>
            <Button
              size="sm"
              variant="ghost"
              disabled={saving}
              onClick={() => setEditing(false)}
            >
              {zh ? "取消" : "Cancel"}
            </Button>
            <Button
              size="sm"
              variant="primary"
              pending={saving}
              disabled={
                saving || !draft.trim()
              }
              onClick={() => void save()}
            >
              {zh ? "发送" : "Send"}
            </Button>
          </div>
        </div>
      ) : (
        <div className="message-action-group min-w-0 max-w-[min(85%,42rem)]">
          <div className="flex min-w-0 flex-col gap-2">
            {messageText ? (
              <div
                className="session-user-message agent-conversation-copy rounded-2xl border px-3.5 py-2.5 text-sm leading-relaxed whitespace-pre-wrap shadow-sm"
                style={{ fontWeight: userMessageFontWeight }}
              >
                {messageText}
              </div>
            ) : null}
            {
}
            {quickActionChips}
            {attachmentCards}
            <MediaParts parts={contentParts} />
            <MessageReferences references={references} />
          </div>
          <MessageActionToolbar
            role="user"
            text={content}
            disabledReason={disabledReason}
            busy={history?.busy}
            onEdit={canEdit ? () => {
              setDraft(messageText);
              setEditing(true);
            } : undefined}
          />
        </div>
      )}
    </div>
  );
});
