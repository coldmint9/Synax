import { memo, useCallback, useRef } from "react";
import { useMediaQuery } from "../../hooks/useMediaQuery";
import { MOTION_KEEP_ATTRIBUTE } from "../../lib/motionPacing";
import { THINKING_STATE_LIVE, THINKING_STATE_STATIC, type ThinkingStateId } from "./marks";
import { bindChipParticleMotion } from "./chipParticleMotion";
import { attachSmilPlayback } from "./smilPlayback";
import "./thinkingStateMark.css";

export type { ThinkingStateId };

export interface ThinkingStateMarkProps {
  state: ThinkingStateId;
  
  live?: boolean;
  intermittent?: boolean;
  size?: number;
  className?: string;
}

const REDUCED_MOTION_QUERY = "(prefers-reduced-motion: reduce)";







function ThinkingStateMarkComponent({
  state,
  live = false,
  size = 18,
  intermittent = false,
  className,
}: ThinkingStateMarkProps) {
  const appliedRef = useRef<string | null>(null);
  const reduced = useMediaQuery(REDUCED_MOTION_QUERY);
  const animate = live && !reduced;
  const markup = animate && !intermittent ? THINKING_STATE_LIVE[state] : THINKING_STATE_STATIC[state];

  const attach = useCallback(
    (host: HTMLSpanElement | null) => {
      if (!host) return;
      
      
      if (appliedRef.current !== markup || host.childElementCount === 0) {
        host.innerHTML = markup;
        appliedRef.current = markup;
      }
      if (!animate) return;
      const svg = host.querySelector("svg");
      if (!svg) return;
      return intermittent ? bindChipParticleMotion(svg, state) : attachSmilPlayback(svg, true);
    },
    [animate, intermittent, markup, state],
  );

  return (
    <span
      ref={attach}
      className={`thinking-state-mark${className ? ` ${className}` : ""}`}
      data-testid="thinking-state-mark"
      data-state={state}
      data-intermittent={intermittent || undefined}
      data-live={animate ? "true" : undefined}
      {...{ [MOTION_KEEP_ATTRIBUTE]: animate ? "" : undefined }}
      style={{ width: size, height: size }}
      aria-hidden="true"
    />
  );
}

export const ThinkingStateMark = memo(ThinkingStateMarkComponent);
