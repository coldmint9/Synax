import {
  createFrameCoalescer,
  listen,
  observeResize,
  type Cleanup,
} from "../../shared/core/dom";

type WindowButtonsApi = {
  platform?: string;
  alignWindowButtons?: (centerY: number) => Promise<boolean>;
};

function desktopApi(): WindowButtonsApi | undefined {
  if (typeof window === "undefined") return undefined;
  return (window as Window & { electronAPI?: WindowButtonsApi }).electronAPI;
}






export function observeDocumentAppearance(
  callback: () => void,
): Cleanup | undefined {
  if (typeof MutationObserver === "undefined" || typeof document === "undefined")
    return undefined;
  const observer = new MutationObserver(callback);
  observer.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["style", "class"],
  });
  return () => observer.disconnect();
}






function attachMacWindowButtons(
  element: HTMLElement | null,
): Cleanup | undefined {
  const api = desktopApi();
  const align = api?.alignWindowButtons;
  if (!element || api?.platform !== "darwin" || !align) return undefined;

  let lastCenter = -1;
  const sync = () => {
    const rect = element.getBoundingClientRect();
    if (rect.height <= 0) return;
    const center = rect.top + rect.height / 2;
    if (center === lastCenter) return;
    lastCenter = center;
    void align(center).catch(() => undefined);
  };
  const frames = createFrameCoalescer(sync);
  const stopResize = observeResize(element, frames.schedule);
  const stopWindowResize = listen(window, "resize", frames.schedule);
  const stopAppearance = observeDocumentAppearance(frames.schedule);
  frames.schedule();
  return () => {
    frames.cancel();
    stopResize?.();
    stopWindowResize?.();
    stopAppearance?.();
  };
}






export function useMacWindowButtons(): (
  element: HTMLElement | null,
) => Cleanup | undefined {
  return attachMacWindowButtons;
}
