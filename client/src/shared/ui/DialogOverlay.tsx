import { useCallback, useRef, type HTMLAttributes } from "react";
import { createPortal } from "react-dom";
import { listen } from "../core/dom";
import { useBackdropFade } from "./ui/ModalMotion";


export function DialogOverlay({
  children,
  className = "",
  ...props
}: HTMLAttributes<HTMLDivElement>) {
  const ref = useRef<HTMLDivElement>(null);
  useBackdropFade(ref);
  
  
  
  
  const attachOverlay = useCallback((element: HTMLDivElement | null) => {
    ref.current = element;
    const viewport = window.visualViewport;
    if (!element || !viewport) return;
    const publish = (name: string, value: number) => {
      element.style.setProperty(name, `${value}px`);
    };
    const measure = () => {
      publish("--dialog-viewport-height", viewport.height);
      publish("--dialog-viewport-width", viewport.width);
      publish("--dialog-viewport-top", viewport.offsetTop);
      publish("--dialog-viewport-left", viewport.offsetLeft);
    };
    measure();
    const stopResize = listen(viewport, "resize", measure);
    const stopScroll = listen(viewport, "scroll", measure);
    return () => {
      ref.current = null;
      stopResize?.();
      stopScroll?.();
    };
  }, []);
  return createPortal(
    <div ref={attachOverlay} className={`dialog-overlay ${className}`} {...props}>
      {children}
    </div>,
    document.body,
  );
}
