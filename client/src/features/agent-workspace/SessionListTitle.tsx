import { useCallback, type ReactNode } from "react";
import { listen, observeResize } from "../../shared/core/dom";
import { SearchHighlight } from "../../shared/ui/SearchHighlight";

const HOVER_DELAY_MS = 500;
const SCROLL_PX_PER_SECOND = 25;


export function SessionListTitle({
  title,
  query,
  terms,
  prefix,
  suffix,
}: {
  title: string;
  query?: string;
  terms?: readonly string[];
  prefix?: ReactNode;
  suffix?: ReactNode;
}) {
  
  const termsKey = terms?.join("\u0000") ?? "";

  




  const attachRoot = useCallback((node: HTMLSpanElement | null) => {
    if (!node) return undefined;
    const root = node;
    const viewport = root.querySelector<HTMLElement>(".session-list-title-viewport");
    const text = root.querySelector<HTMLElement>(".session-list-title-text");
    const blur = root.querySelector<HTMLElement>(".session-list-title-blur");
    if (!viewport || !text || !blur) return undefined;
    root.title = title;
    const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
    let hovered = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let animation: Animation | undefined;
    let blurAnimation: Animation | undefined;
    let width = -1;
    let textWidth = -1;

    const measure = () => {
      const nextWidth = viewport.clientWidth;
      const nextTextWidth = text.scrollWidth;
      const changed = width !== nextWidth || textWidth !== nextTextWidth;
      width = nextWidth;
      textWidth = nextTextWidth;
      const overflowing = width > 0 && textWidth > width + 1;
      if (overflowing) {
        viewport.dataset.overflow = "true";
        if (!blur.firstElementChild) {
          
          const copy = text.cloneNode(true) as HTMLSpanElement;
          copy.className = "session-list-title-blur-text";
          blur.replaceChildren(copy);
        }
      } else {
        delete viewport.dataset.overflow;
        blur.replaceChildren();
      }
      return changed;
    };
    const reset = () => {
      clearTimeout(timer);
      timer = undefined;
      if (animation) {
        animation.onfinish = null;
        animation.cancel();
      }
      animation = undefined;
      blurAnimation?.cancel();
      blurAnimation = undefined;
      delete viewport.dataset.scrolling;
      delete viewport.dataset.atEnd;
      root.title = title;
    };
    const schedule = () => {
      reset();
      measure();
      if (!hovered || motion.matches || typeof text.animate !== "function" || !viewport.dataset.overflow) return;
      timer = setTimeout(() => {
        timer = undefined;
        measure();
        if (!hovered || motion.matches || !viewport.dataset.overflow) return;
        const distance = textWidth - width;
        root.removeAttribute("title");
        viewport.dataset.scrolling = "true";
        const frames = [{ transform: "translateX(0)" }, { transform: `translateX(-${distance}px)` }];
        const timing: KeyframeAnimationOptions = {
          duration: distance / SCROLL_PX_PER_SECOND * 1000,
          easing: "linear",
          fill: "forwards",
          iterations: 1,
        };
        const current = text.animate(frames, timing);
        animation = current;
        const copy = blur.firstElementChild as HTMLElement | null;
        if (typeof copy?.animate === "function") blurAnimation = copy.animate(frames, timing);
        const startTime = document.timeline?.currentTime;
        if (typeof startTime === "number") {
          current.startTime = startTime;
          if (blurAnimation) blurAnimation.startTime = startTime;
        }
        current.onfinish = () => {
          if (animation !== current || !hovered) return;
          
          viewport.dataset.atEnd = "true";
          blurAnimation?.cancel();
          blurAnimation = undefined;
        };
      }, HOVER_DELAY_MS);
    };
    const remeasure = () => {
      if (measure()) schedule();
    };
    const leave = () => {
      hovered = false;
      reset();
      measure();
    };
    const enter = (event?: PointerEvent) => {
      if (event?.pointerType === "touch" || hovered) return;
      hovered = true;
      schedule();
    };

    
    const stopViewportResize = observeResize(viewport, remeasure);
    const stopTextResize = observeResize(text, remeasure);
    const stopWindowResize =
      typeof ResizeObserver === "undefined" ? listen(window, "resize", remeasure) : undefined;
    const stopFonts =
      typeof ResizeObserver === "undefined" ? listen(document.fonts, "loadingdone", remeasure) : undefined;
    measure();
    const stopEnter = listen(root, "pointerenter", (event) => enter(event as PointerEvent));
    const stopLeave = listen(root, "pointerleave", leave);
    const stopMotion = listen(motion, "change", schedule);
    const stopWindowBlur = listen(window, "blur", leave);
    if (root.matches(":hover")) enter();
    return () => {
      reset();
      stopViewportResize?.();
      stopTextResize?.();
      stopWindowResize?.();
      stopFonts?.();
      blur.replaceChildren();
      delete viewport.dataset.overflow;
      stopEnter?.();
      stopLeave?.();
      stopMotion?.();
      stopWindowBlur?.();
    };
  }, [title, query, termsKey]);

  return (
    <span ref={attachRoot} className="session-list-title" title={title}>
      {prefix}
      <span className="session-list-title-viewport">
        <span className="session-list-title-sharp">
          <span className="session-list-title-text">
            <SearchHighlight text={title} query={query} terms={terms} />
          </span>
        </span>
        <span className="session-list-title-blur" aria-hidden="true" />
      </span>
      {suffix}
    </span>
  );
}
