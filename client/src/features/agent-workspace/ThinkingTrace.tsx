import { useId, useState, type ReactNode } from "react";
import { ChevronRight } from "@/shared/ui/icons";
import { ThinkingStateMark } from "@/shared/ui/thinking-state";
import { Button as HeadlessButton } from "@headlessui/react";
import { ActivityDisclosure } from "./ActivityDisclosure";
import "./conversationFlow.css";


const expandedTraces = new Map<string, boolean>();

export function ThinkingGlyph({ live = false }: { live?: boolean }) {
  return <ThinkingStateMark state="think" live={live} size={18} />;
}

interface Props {
  label: string;
  working?: boolean;
  icon?: ReactNode;
  children?: ReactNode;
  footer?: ReactNode;
  rememberKey?: string;
  title?: string;
  meta?: string | null;
  preview?: string;
  maxHeight?: string | number;
  variant?: "reasoning" | "steps" | "coding" | "search";
}


export function ThinkingTrace({
  label,
  working = false,
  icon,
  children,
  footer,
  rememberKey,
  title,
  meta,
  preview,
  maxHeight = 240,
  variant = "reasoning",
}: Props) {
  const [manual, setManual] = useState<boolean | null>(() =>
    rememberKey ? (expandedTraces.get(rememberKey) ?? null) : null,
  );
  
  
  
  const [choiceKey, setChoiceKey] = useState(rememberKey);
  if (choiceKey !== rememberKey) {
    setChoiceKey(rememberKey);
    setManual(rememberKey ? (expandedTraces.get(rememberKey) ?? null) : null);
  }
  const hasBody = Boolean(children);
  const expandable = hasBody;
  const expanded = expandable && (manual ?? false);
  const bodyId = useId();

  const heading = (
    <>
      <span className="bui-thinking-symbol">{icon ?? <ThinkingGlyph live={working} />}</span>
      <span className="bui-thinking-copy">
        <span className="bui-thinking-label">{label}</span>
        {!expanded && preview && <span className="bui-thinking-preview">{preview}</span>}
      </span>
      {meta && <span className="bui-thinking-meta">{meta}</span>}
      {expandable && (
        <ChevronRight
          size={14}
          className="bui-thinking-chevron"
          aria-hidden="true"
        />
      )}
    </>
  );

  return (
    <div
      className="bui-thinking"
      data-live={working || undefined}
      data-expanded={expanded}
      data-variant={variant}
    >
      {expandable ? (
        <HeadlessButton
          type="button"
          className="bui-thinking-trigger"
          aria-expanded={expanded}
          aria-controls={bodyId}
          title={expanded ? undefined : title}
          onClick={() => {
            const next = !expanded;
            setManual(next);
            if (rememberKey) expandedTraces.set(rememberKey, next);
          }}
        >
          {heading}
        </HeadlessButton>
      ) : (
        <div className="bui-thinking-trigger" title={title}>
          {heading}
        </div>
      )}
      {expandable && (
        <ActivityDisclosure open={expanded} id={bodyId} className="bui-thinking-reveal">
          <div className="bui-thinking-trace">
            <div data-activity-body="" className="bui-thinking-body session-work-log-body" style={{ maxHeight }}>
              {children}
            </div>
            {footer}
          </div>
        </ActivityDisclosure>
      )}
    </div>
  );
}
