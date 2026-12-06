import { act } from "@testing-library/react";
import { vi } from "vitest";







export function stubVirtualListLayout({
  viewport,
  rowHeight,
  isScrollport = target => (target as HTMLElement).dataset?.testid === "scroll",
}: {
  viewport: number;
  rowHeight: number;
  
  isScrollport?: (target: Element) => boolean;
}) {
  vi.stubGlobal("ResizeObserver", class {
    constructor(private callback: ResizeObserverCallback) {}
    observe(target: Element) {
      queueMicrotask(() => {
        this.callback(
          [
            {
              target,
              contentRect: {
                width: 700,
                height: isScrollport(target) ? viewport : rowHeight,
              },
            } as unknown as ResizeObserverEntry,
          ],
          this as unknown as ResizeObserver,
        );
      });
    }
    unobserve() {}
    disconnect() {}
  });
  
  Object.defineProperty(HTMLElement.prototype, "offsetParent", {
    configurable: true,
    get() {
      return document.body;
    },
  });
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(viewport);
}


export async function settleVirtualList() {
  await act(async () => {});
  await act(async () => {
    await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
  });
}


export function scrollVirtualList(root: HTMLElement, offset?: number) {
  act(() => {
    if (offset !== undefined) root.scrollTop = offset;
    root.dispatchEvent(new Event("scroll"));
  });
}
