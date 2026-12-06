import type { Transition } from "motion/react";
import { useCallback, useState, useSyncExternalStore } from "react";
import { subscribeFrame } from "../../core/frameTicker";
import {
  scale,
  spring,
  transition as motionTransition,
  useTempoTransition,
} from "../../design/animateMotion";

type Side = "top" | "bottom" | "left" | "right";
type Align = "start" | "center" | "end";


function originFor(side: Side, align: Align): string {
  const vertical = side === "bottom" ? "top" : side === "top" ? "bottom" : "center";
  const horizontal =
    side === "left" ? "right"
      : side === "right" ? "left"
        : align === "start" ? "left" : align === "end" ? "right" : "center";
  return `${vertical} ${horizontal}`;
}







export function useAnchoredPanelMotion({
  side = "bottom",
  align = "start",
  from = scale.menu,
  token = motionTransition.menu,
}: {
  side?: Side;
  align?: Align;
  
  from?: number;
  
  token?: Transition;
} = {}) {
  const enter = useTempoTransition(token);
  return {
    initial: { opacity: 0, scale: from },
    animate: { opacity: 1, scale: 1, transition: enter },
    style: { transformOrigin: originFor(side, align) },
  };
}


export const POPOVER_MOTION = { from: scale.popover, token: spring.pop } as const;

export const TOOLTIP_MOTION = { from: scale.tooltip, token: spring.pop } as const;





function createFrameGate() {
  let passed = false;
  const listeners = new Set<() => void>();
  let release: (() => void) | null = null;

  function stop() {
    release?.();
    release = null;
  }

  return {
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
        if (listeners.size === 0) stop();
      };
    },
    getSnapshot: () => passed,
    arm() {
      stop();
      passed = false;
      release = subscribeFrame(() => {
        stop();
        passed = true;
        for (const notify of [...listeners]) notify();
      });
    },
    reset() {
      stop();
      passed = false;
    },
  };
}








export function usePositionedVisibility(positioned: boolean, active = true): boolean {
  
  const instant = import.meta.env.MODE === "test";
  const [gate] = useState(createFrameGate);
  const enabled = instant && active && !positioned;
  const subscribe = useCallback(
    (listener: () => void) => {
      if (!enabled) {
        
        gate.reset();
        return () => {};
      }
      const unsubscribe = gate.subscribe(listener);
      gate.arm();
      return () => {
        unsubscribe();
        gate.reset();
      };
    },
    [enabled, gate],
  );
  const passed = useSyncExternalStore(subscribe, gate.getSnapshot, gate.getSnapshot);
  return positioned || (enabled && passed);
}
