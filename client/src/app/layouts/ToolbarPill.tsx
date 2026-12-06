import {
  useCallback,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import { observeResize } from "../../shared/core/dom";
import { subscribeFrame } from "../../shared/core/frameTicker";
import { loadMotion, reducedMotion } from "../../shared/design/motion";
import { IslandSurface } from "./IslandSurface";


const RETRACT_MS = 280;


export function ToolbarPill({
  visible,
  children,
}: {
  visible: boolean;
  children: ReactNode;
}) {
  const [mounted, setMounted] = useState(visible);
  const [width, setWidth] = useState(0);
  
  const styledNode = useRef<HTMLDivElement | null>(null);

  
  
  if (visible && !mounted) setMounted(true);

  const finishRetraction = useCallback(() => setMounted(false), []);

  
  
  
  const attachSlot = useCallback(
    (node: HTMLDivElement | null) => {
      if (!node) return undefined;
      if (styledNode.current !== node) {
        styledNode.current = node;
        
        
        if (!reducedMotion()) {
          node.style.width = "0px";
          node.style.opacity = "0";
          node.style.transform = "translateX(-8px)";
        }
      }
      if (!mounted || (visible && width === 0)) return undefined;
      let disposed = false;
      let cleanup: (() => void) | undefined;
      let epoch = 0;
      const settle = () => {
        node.style.removeProperty("width");
        node.style.removeProperty("opacity");
        node.style.removeProperty("transform");
      };
      const animate = async () => {
        const current = ++epoch;
        if (reducedMotion()) {
          settle();
          return;
        }
        const motion = await loadMotion().catch(() => null);
        if (disposed || current !== epoch) return;
        if (!motion || reducedMotion()) {
          settle();
          return;
        }
        const gap =
          parseFloat(getComputedStyle(node).getPropertyValue("--toolbar-gap")) || 8;
        motion.to(node, {
          width: visible ? width + gap : 0,
          opacity: visible ? 1 : 0,
          x: visible ? 0 : -8,
          duration: 0.24,
          ease: "power3.out",
          overwrite: true,
        });
        cleanup = () => motion.killTweensOf(node);
      };
      void animate();
      const preference = window.matchMedia("(prefers-reduced-motion: reduce)");
      const onPreference = () => {
        cleanup?.();
        void animate();
      };
      preference.addEventListener("change", onPreference);
      return () => {
        disposed = true;
        cleanup?.();
        preference.removeEventListener("change", onPreference);
      };
    },
    [visible, mounted, width],
  );

  
  
  
  const attachPill = useCallback(
    (node: HTMLDivElement | null) => {
      if (!node) return undefined;
      const syncWidth = () => setWidth(Math.round(node.offsetWidth));
      const stopResize = observeResize(node, syncWidth);
      let stopFrames: (() => void) | undefined;
      if (!visible) {
        if (reducedMotion()) {
          finishRetraction();
        } else {
          let elapsed = 0;
          stopFrames = subscribeFrame((_now, deltaMs) => {
            elapsed += deltaMs;
            if (elapsed < RETRACT_MS) return;
            stopFrames?.();
            finishRetraction();
          });
        }
      }
      return () => {
        stopResize?.();
        stopFrames?.();
      };
    },
    [visible, finishRetraction],
  );

  return (
    <div
      ref={attachSlot}
      className={`wh-pill-slot ${visible ? "open" : "closing"}`}
      style={{ "--toolbar-width": `${width}px` } as CSSProperties}
      aria-hidden={!visible}
      inert={!visible}
    >
      {mounted && (
        <IslandSurface ref={attachPill}>{children}</IslandSurface>
      )}
    </div>
  );
}
