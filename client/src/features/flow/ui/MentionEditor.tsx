import {
  useCallback,
  useId,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  type ClipboardEvent,
  type KeyboardEvent,
  type Ref,
} from "react";
import { motion } from "motion/react";
import type { MentionMember } from "./mention-query";
import { useLocale } from "../../../shared/hooks/useLocale";
import { FlowAvatar } from "./flow-bits";
import { useFlowMotion } from "./flow-motion";
import {
  mentionOptionKey,
  mentionOptionLabel,
  mentionOptions,
  mentionQueryAt,
  type MentionOption,
} from "./mention-query";


const MAX_CHARS = 16_000;
const MAX_HEIGHT = 168;

export interface MentionEditorHandle {
  focus: () => void;
  
  draft: () => MentionDraft;
  
  clear: () => void;
}

export interface MentionDraft {
  text: string;
  mentionAgentIds: string[];
}










export function MentionEditor({
  members,
  placeholder,
  label,
  onChange,
  onSubmit,
  onCancelReply,
  onPasteFiles,
  ref,
}: {
  members: readonly MentionMember[];
  placeholder: string;
  label: string;
  onChange: (draft: MentionDraft) => void;
  onSubmit: () => void;
  onCancelReply: () => void;
  
  onPasteFiles?: (files: FileList) => void;
  ref?: Ref<MentionEditorHandle>;
}) {
  const { t } = useLocale();
  const motionTokens = useFlowMotion();
  const editor = useRef<HTMLDivElement>(null);
  const composing = useRef(false);
  const optionBase = useId();
  const [menu, setMenu] = useState<{ query: string; active: number } | null>(null);

  const query = menu?.query;
  const options = useMemo(
    () => query === undefined ? [] : mentionOptions({ members, query, everyoneLabel: t("flowMentionAll") }).slice(0, 50),
    [members, query, t],
  );

  
  const caret = useCallback((): { node: Text; offset: number } | null => {
    const root = editor.current;
    const selection = window.getSelection();
    if (!root || !selection || selection.rangeCount === 0) return null;
    const range = selection.getRangeAt(0);
    if (!range.collapsed || !root.contains(range.startContainer)) return null;
    if (range.startContainer.nodeType !== Node.TEXT_NODE) return null;
    return { node: range.startContainer as Text, offset: range.startOffset };
  }, []);

  const readEditor = useCallback((): MentionDraft => {
    const root = editor.current;
    if (!root) return { text: "", mentionAgentIds: [] };
    const parts: string[] = [];
    const ids: string[] = [];
    const walk = (node: Node) => {
      for (const child of Array.from(node.childNodes)) {
        if (child.nodeType === Node.TEXT_NODE) {
          parts.push(child.nodeValue ?? "");
          continue;
        }
        if (child.nodeType !== Node.ELEMENT_NODE) continue;
        const element = child as HTMLElement;
        if (element.dataset.everyone) {
          parts.push(`@${element.dataset.mentionName ?? t("flowMentionAll")}`);
          ids.push(...members.map((member) => member.agentId));
        } else if (element.dataset.mentionId) {
          parts.push(`@${element.dataset.mentionName ?? element.dataset.mentionId}`);
          ids.push(element.dataset.mentionId);
        } else if (element.tagName === "BR") {
          parts.push("\n");
        } else {
          walk(element);
        }
      }
    };
    walk(root);
    return { text: parts.join(""), mentionAgentIds: [...new Set(ids)] };
  }, [members, t]);

  const fit = useCallback(() => {
    const root = editor.current;
    if (!root) return;
    root.style.height = "auto";
    root.style.height = `${Math.min(root.scrollHeight, MAX_HEIGHT)}px`;
  }, []);

  const emit = useCallback(() => {
    const draft = readEditor();
    onChange(draft.text.length > MAX_CHARS ? { ...draft, text: draft.text.slice(0, MAX_CHARS) } : draft);
    fit();
  }, [fit, onChange, readEditor]);

  const detect = useCallback(() => {
    const at = caret();
    if (!at || members.length === 0) {
      setMenu(null);
      return;
    }
    const trigger = mentionQueryAt(at.node.data.slice(0, at.offset));
    setMenu(trigger ? { query: trigger.query, active: 0 } : null);
  }, [caret, members.length]);

  const onInput = useCallback(() => {
    emit();
    
    if (composing.current) setMenu(null);
    else detect();
  }, [detect, emit]);

  
  const insertText = useCallback(
    (text: string) => {
      const selection = window.getSelection();
      if (!selection || selection.rangeCount === 0) return;
      const range = selection.getRangeAt(0);
      range.deleteContents();
      const node = document.createTextNode(text);
      range.insertNode(node);
      range.setStart(node, node.length);
      range.collapse(true);
      selection.removeAllRanges();
      selection.addRange(range);
      emit();
    },
    [emit],
  );

  
  const pick = useCallback(
    (option: MentionOption) => {
      const root = editor.current;
      const at = caret();
      setMenu(null);
      if (!root || !at) return;
      const before = at.node.data.slice(0, at.offset);
      const trigger = mentionQueryAt(before);
      if (!trigger) return;
      
      at.node.deleteData(trigger.start, before.length - trigger.start);

      const name = mentionOptionLabel(option, t("flowMentionAll"));
      const pill = document.createElement("span");
      pill.className = "flow-mt";
      pill.contentEditable = "false";
      pill.dataset.mentionName = name;
      if (option.kind === "everyone") pill.dataset.everyone = "1";
      else pill.dataset.mentionId = option.agentId;
      pill.textContent = `@${name}`;

      const space = document.createTextNode(" ");
      const parent = at.node.parentNode;
      if (!parent) return;
      parent.insertBefore(pill, at.node.nextSibling);
      parent.insertBefore(space, pill.nextSibling);

      const range = document.createRange();
      range.setStart(space, 1);
      range.collapse(true);
      const selection = window.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
      root.focus();
      emit();
    },
    [caret, emit, t],
  );

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (menu) {
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        const count = Math.max(options.length, 1);
        const step = event.key === "ArrowDown" ? 1 : -1;
        setMenu((current) => current && { ...current, active: (current.active + step + count) % count });
        return;
      }
      if (event.key === "Enter" || event.key === "Tab") {
        event.preventDefault();
        const option = options[Math.min(menu.active, options.length - 1)];
        if (option) pick(option);
        return;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        setMenu(null);
        return;
      }
    }
    if (event.key === "Enter") {
      event.preventDefault();
      if (event.shiftKey) insertText("\n");
      else onSubmit();
      return;
    }
    if (event.key === "Escape") {
      event.stopPropagation();
      onCancelReply();
    }
  };

  const onPaste = (event: ClipboardEvent<HTMLDivElement>) => {
    const files = event.clipboardData?.files;
    if (files?.length && onPasteFiles) {
      event.preventDefault();
      onPasteFiles(files);
      return;
    }
    const text = event.clipboardData?.getData("text/plain");
    if (!text) return;
    
    event.preventDefault();
    insertText(text);
  };

  useImperativeHandle(
    ref,
    () => ({
      focus: () => editor.current?.focus(),
      draft: readEditor,
      clear: () => {
        const root = editor.current;
        if (!root) return;
        root.replaceChildren();
        root.style.height = "auto";
        setMenu(null);
        onChange({ text: "", mentionAgentIds: [] });
      },
    }),
    [onChange, readEditor],
  );

  const activeId = menu && options.length ? `${optionBase}-${Math.min(menu.active, options.length - 1)}` : undefined;

  return (
    <>
      {
}
      {menu && options.length > 0 && (
        <motion.div
          className="flow-sug"
          role="listbox"
          aria-label={t("flowMentionMembers")}
          initial={motionTokens.reduce ? false : { opacity: 0, y: 8, scale: 0.98 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          transition={motionTokens.pop}
        >
            {options.map((option, index) => {
              const member = option.kind === "member" ? members.find((m) => m.agentId === option.agentId) : undefined;
              return (
                <button
                  key={mentionOptionKey(option)}
                  id={`${optionBase}-${index}`}
                  type="button"
                  role="option"
                  aria-selected={index === (menu.active ?? 0)}
                  className="it"
                  
                  onMouseDown={(event) => event.preventDefault()}
                  onMouseEnter={() => setMenu((current) => current && { ...current, active: index })}
                  onClick={() => pick(option)}
                >
                  {option.kind === "everyone" ? (
                    <FlowAvatar mono label="@" size="sm" />
                  ) : (
                    <FlowAvatar member={member ?? { name: option.name, hue: 250 }} size="sm" />
                  )}
                  <b>{mentionOptionLabel(option, t("flowMentionAll"))}</b>
                  <small>{option.kind === "everyone" ? members.length : option.role}</small>
                </button>
              );
            })}
        </motion.div>
      )}
      <div
        ref={editor}
        className="flow-mti"
        role="textbox"
        aria-label={label}
        aria-multiline="true"
        aria-autocomplete="list"
        aria-activedescendant={activeId}
        data-placeholder={placeholder}
        contentEditable
        suppressContentEditableWarning
        onInput={onInput}
        onKeyDown={onKeyDown}
        onPaste={onPaste}
        onCompositionStart={() => {
          composing.current = true;
        }}
        onCompositionEnd={() => {
          composing.current = false;
          onInput();
        }}
        onBlur={() => setMenu(null)}
        onMouseDown={() => {
          if (menu) setMenu(null);
        }}
      />
    </>
  );
}
