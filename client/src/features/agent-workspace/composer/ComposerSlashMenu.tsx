import type { CSSProperties, RefObject } from "react";
import {
  ArrowLeftRight,
  Bug,
  GitPullRequest,
  Goal,
  ListChecks,
  Minimize2,
  PanelRightOpen,
  Paperclip,
  Plug,
  ShieldCheck,
} from "lucide-react";
import { Bot, FileText, Sparkles } from "@/shared/ui/icons";
import type { SlashCommandIcon } from "./composerSlashCommands";
import "./composerSlashMenu.css";


export interface SlashMenuRow {
  id: string;
  
  token?: string;
  title: string;
  description: string;
  icon: SlashCommandIcon;
  
  disabledReason?: string;
}

interface Props {
  listId: string;
  rows: readonly SlashMenuRow[];
  activeIndex: number;
  loading: boolean;
  error?: string;
  emptyLabel: string;
  ariaLabel: string;
  style: CSSProperties;
  menuRef: RefObject<HTMLDivElement | null>;
  onHover: (index: number) => void;
  onSelect: (index: number) => void;
}

const ICONS = {
  compact: Minimize2,
  file: FileText,
  skill: Sparkles,
  mcp: Plug,
  subagent: Bot,
  goal: Goal,
  review: GitPullRequest,
  diagnose: Bug,
  plan: ListChecks,
  release: ShieldCheck,
  handoff: ArrowLeftRight,
  attach: Paperclip,
  side: PanelRightOpen,
} as const;





export function ComposerSlashMenu({
  listId,
  rows,
  activeIndex,
  loading,
  error,
  emptyLabel,
  ariaLabel,
  style,
  menuRef,
  onHover,
  onSelect,
}: Props) {
  return (
    <div
      ref={menuRef}
      className="session-slash-menu"
      style={style}
      onMouseDown={(event) => event.preventDefault()}
    >
      <div id={listId} role="listbox" aria-label={ariaLabel}>
        {rows.map((row, index) => {
          const Icon = ICONS[row.icon];
          const disabled = Boolean(row.disabledReason);
          return (
            <div
              key={row.id}
              id={`${listId}-${index}`}
              role="option"
              aria-selected={index === activeIndex}
              aria-disabled={disabled}
              aria-label={`${row.token ? `${row.token} ` : ""}${row.title}：${row.description}${disabled ? `（${row.disabledReason}）` : ""}`}
              className="session-slash-option"
              onMouseEnter={() => onHover(index)}
              onClick={() => onSelect(index)}
            >
              <Icon size={15} aria-hidden="true" />
              <span className="session-slash-name">{row.title}</span>
              <span className="session-slash-desc">
                {row.description}
                {disabled ? `（${row.disabledReason}）` : ""}
              </span>
            </div>
          );
        })}
      </div>
      {loading && (
        <p className="session-slash-status" role="status">
          正在加载…
        </p>
      )}
      {!loading && !rows.length && (
        <p
          className={error ? "session-slash-status is-error" : "session-slash-status"}
          role={error ? "alert" : "status"}
        >
          {error ?? emptyLabel}
        </p>
      )}
      {loading === false && rows.length > 0 && error && (
        <p className="session-slash-status is-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
