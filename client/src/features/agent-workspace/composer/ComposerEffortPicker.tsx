import { useMemo, useRef } from "react";
import { ComposerEffortControl } from "./ComposerEffortControl";
import {
  Popover,
  PopoverButton,
  PopoverPanel,
} from "@/shared/ui/ui/Popover";
import { OverlayStateObserver } from "@/shared/ui/ui/OverlayStateObserver";
import type { ReasoningEffort } from "../../../adapters/transport/agentRuntime";
import {
  ALL_REASONING_EFFORTS,
  parseReasoningEfforts,
} from "../../settings/lib/providerPresets";
import { useLocale } from "../../../shared/hooks/useLocale";
import "./composerEffortPicker.css";

export type ComposerReasoningEffort = ReasoningEffort;

const FALLBACK: ReasoningEffort = "high";

interface Props {
  effort: ReasoningEffort;
  allowed?: ReasoningEffort[];
  modelLabel?: string | null;
  onChange: (effort: ReasoningEffort) => void;
  disabled?: boolean;
  onOverlayOpenChange?: (open: boolean) => void;
}

export function ComposerEffortPicker(props: Props) {
  return (
    <Popover>
      {({ open, close }) => (
        <EffortPickerContent {...props} open={open} close={close} />
      )}
    </Popover>
  );
}

function EffortPickerContent({
  effort,
  allowed,
  onChange,
  disabled,
  onOverlayOpenChange,
  open,
  close,
}: Props & { open: boolean; close: () => void }) {
  const { t } = useLocale();
  const levels = useMemo<ReasoningEffort[]>(() => {
    const configured = parseReasoningEfforts(allowed);
    return configured.length > 0 ? configured : ALL_REASONING_EFFORTS;
  }, [allowed]);

  const activeEffort = levels.includes(effort)
    ? effort
    : levels.includes(FALLBACK)
      ? FALLBACK
      : (levels[0] ?? FALLBACK);

  





  const committed = useRef<{
    open: boolean;
    disabled: boolean | undefined;
    levels: ReasoningEffort[];
    effort: ReasoningEffort;
    onChange: (effort: ReasoningEffort) => void;
  } | null>(null);
  const reconcile = (node: HTMLSpanElement | null) => {
    if (!node) return;
    const before = committed.current;
    committed.current = { open, disabled, levels, effort, onChange };
    if (
      before &&
      before.open === open &&
      before.disabled === disabled &&
      before.levels === levels &&
      before.effort === effort &&
      before.onChange === onChange
    )
      return;
    if (disabled && open) {
      close();
      return;
    }
    
    if (!open || disabled || levels.includes(effort)) return;
    const fallback = levels.includes(FALLBACK)
      ? FALLBACK
      : (levels[0] ?? FALLBACK);
    if (fallback !== effort) onChange(fallback);
  };

  return (
    <>
      <span hidden ref={reconcile} />
      <OverlayStateObserver open={open} onOpenChange={onOverlayOpenChange} />
      <PopoverButton
        aria-label={t("effortLabel")}
        disabled={disabled}
        className={`agent-dock-composer-chip inline-flex h-7 max-w-[4.75rem] shrink-0 items-center rounded-full px-2.5 text-[11px] font-normal text-muted-foreground${
          disabled ? " pointer-events-none opacity-50" : ""
        }`}
      >
        {
}
        <span className="truncate font-medium tracking-tight text-foreground/85">
          {activeEffort}
        </span>
      </PopoverButton>
      <PopoverPanel
        focus
        anchor={{ to: "top end", gap: 8, padding: 8 }}
        className="composer-effort-picker z-50 w-[20rem] overflow-hidden p-0"
      >
        {open && (
          <div className="composer-effort-content">
            <ComposerEffortControl
              effort={activeEffort}
              levels={levels}
              label={t("effortLabel")}
              disabled={disabled}
              onChange={onChange}
            />
            <p className="composer-effort-hint">
              {allowed && allowed.length > 0
                ? t("effortAllowedHint")
                : t("effortUnrestrictedHint")}
            </p>
          </div>
        )}
      </PopoverPanel>
    </>
  );
}
