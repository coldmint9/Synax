import { Portal } from "@headlessui/react";
import {
  autoUpdate,
  flip,
  offset,
  safePolygon,
  shift,
  useDismiss,
  useFloating,
  useFocus,
  useHover,
  useInteractions,
  useRole,
} from "@floating-ui/react";
import { motion } from "motion/react";
import { useState } from "react";
import type { ComposerContextUsage } from "../contextUsage";
import { formatContextLimit, formatTokenCount } from "../../../shared/lib/formatTokens";
import { useLocale } from "../../../shared/hooks/useLocale";
import { useAnchoredPanelMotion, usePositionedVisibility, TOOLTIP_MOTION } from "../../../shared/ui/ui/anchoredMotion";
import "./composerContextRing.css";

const SIZE = 16;
const STROKE = 2.25;
const RADIUS = (SIZE - STROKE) / 2;
const CIRCUMFERENCE = 2 * Math.PI * RADIUS;




export function ComposerContextRing({
  usage,
}: {
  usage: ComposerContextUsage | null;
}) {
  const { locale } = useLocale();
  const zh = locale === "zh";
  const entrance = useAnchoredPanelMotion({ side: "top", align: "end", ...TOOLTIP_MOTION });
  const [open, setOpen] = useState(false);
  const { refs, floatingStyles, context, isPositioned } = useFloating({
    open,
    onOpenChange: setOpen,
    placement: "top-end",
    middleware: [offset(8), flip(), shift({ padding: 8 })],
    whileElementsMounted: autoUpdate,
  });
  const panelVisible = usePositionedVisibility(isPositioned, open);
  const hover = useHover(context, {
    mouseOnly: true,
    delay: { open: 90, close: 140 },
    handleClose: safePolygon({ blockPointerEvents: false }),
  });
  const focus = useFocus(context);
  const dismiss = useDismiss(context, { escapeKey: true });
  const role = useRole(context, { role: "tooltip" });
  const { getReferenceProps, getFloatingProps } = useInteractions([
    hover,
    focus,
    dismiss,
    role,
  ]);

  if (!usage) return null;
  const estimated = usage.source === "compaction-estimate";
  const label = estimated
    ? zh ? "压缩后估算" : "After compaction (estimated)"
    : zh ? "上次请求占用" : "Last request usage";
  const limit = usage.limit;
  const windowPercent =
    limit && limit > 0
      ? Math.min(100, Math.max(0, (usage.total / limit) * 100))
      : null;
  const tone =
    windowPercent !== null && windowPercent >= 85
      ? "danger"
      : windowPercent !== null && windowPercent >= 70
        ? "warning"
        : "normal";
  const dash = windowPercent === null ? 0 : windowPercent / 100;
  const percentLabel =
    windowPercent === null ? "—" : `${Number(windowPercent.toFixed(1))}%`;
  const totalLabel = `${formatTokenCount(usage.total)}${
    limit ? ` / ${formatContextLimit(limit)}` : ""
  }`;
  const updatedAt = usage.measuredAt
    ? new Date(usage.measuredAt).toLocaleTimeString(
        zh ? "zh-CN" : "en-US",
        { hour: "2-digit", minute: "2-digit" },
      )
    : null;

  return (
    <span className="composer-context-ring shrink-0">
      <button
        type="button"
        ref={refs.setReference}
        {...getReferenceProps({
          "aria-label": `${label} ${percentLabel}${zh ? "，" : ", "}${totalLabel}`,
          title: `${label} ${percentLabel} · ${totalLabel}`,
          className: "composer-context-ring__trigger",
        })}
      >
        <svg width={SIZE} height={SIZE} viewBox={`0 0 ${SIZE} ${SIZE}`} aria-hidden="true">
          <circle
            className="composer-context-ring__track"
            cx={SIZE / 2}
            cy={SIZE / 2}
            r={RADIUS}
            fill="none"
            strokeWidth={STROKE}
          />
          <circle
            className="composer-context-ring__value"
            cx={SIZE / 2}
            cy={SIZE / 2}
            r={RADIUS}
            fill="none"
            strokeWidth={STROKE}
            strokeLinecap="round"
            strokeDasharray={CIRCUMFERENCE}
            strokeDashoffset={CIRCUMFERENCE * (1 - dash)}
            transform={`rotate(-90 ${SIZE / 2} ${SIZE / 2})`}
            data-tone={tone}
          />
        </svg>
      </button>
      {open && (
        <Portal>
          <div
            ref={refs.setFloating}
            style={{ ...floatingStyles, visibility: panelVisible ? undefined : "hidden" }}
            {...getFloatingProps()}
            className="composer-context-ring__floating"
          >
            <motion.div
              {...entrance}
              className="composer-context-ring__panel"
            >
            <div className="composer-context-ring__head">
              <span>{label}</span>
              <span className="composer-context-ring__head-value">
                {percentLabel}
              </span>
            </div>
            <div className="composer-context-ring__total">
              <span>{totalLabel}</span>
              {updatedAt && (
                <span className="composer-context-ring__time">
                  {zh ? `${updatedAt} 更新` : `Updated ${updatedAt}`}
                </span>
              )}
            </div>
            {!estimated && <p className="composer-context-ring__note">
              {zh
                ? "上一次有用量回报的请求，含缓存输入。"
                : "Input for the last request with reported usage, including cache."}
            </p>}
            </motion.div>
          </div>
        </Portal>
      )}
    </span>
  );
}
