import { useCallback, useSyncExternalStore, type RefObject } from "react";
import { createFrameCoalescer } from "../../shared/core/dom";

const BODY =
  ":scope > .dashboard-panel-content > .ws-card > .ws-card-body:not([hidden]), :scope > .dashboard-panel-content > .work-runtime-details > .ws-card > .ws-card-body:not([hidden])";
const ITEM =
  ".ws-row, .ws-tree-folder, .bui-process-row, .work-todos > li, .ws-card-head, .accordion__trigger, .ws-empty, .runtime-status-details > div:first-child";
const MIN_HEIGHT = "--dashboard-panel-min-height";


const noSnapshot = () => null;








function contentHeight(body: HTMLElement | null) {
  if (!body) return 0;
  const flex = body.style.flex;
  const scrollTop = body.scrollTop;
  body.style.flex = "0 0 auto";
  const height = body.offsetHeight;
  body.style.flex = flex;
  body.scrollTop = scrollTop;
  return height;
}







export function useDashboardMinimumHeight(
  root: RefObject<HTMLDivElement | null>,
) {
  const subscribe = useCallback(() => {
    const viewport = root.current;
    if (!viewport) return () => {};
    let observed = new Set<Element>();
    const schedule = () => frames.schedule();
    const resize = new ResizeObserver(schedule);
    const measure = () => {
      const viewportHeight = `${viewport.clientHeight}px`;
      if (viewport.style.getPropertyValue('--dashboard-viewport-height') !== viewportHeight)
        viewport.style.setProperty('--dashboard-viewport-height', viewportHeight);
      const next = new Set<Element>([viewport]);
      const measurements: {
        panel: HTMLElement;
        header: number;
        preferred: number;
      }[] = [];
      const panels = [
        ...viewport.querySelectorAll<HTMLElement>("[data-dashboard-panel]"),
      ].filter((panel) => panel.offsetHeight > 0);
      panels.forEach((panel) => {
        const heading = panel.querySelector<HTMLElement>(".ws-card-head");
        const headerHeight = (heading?.offsetHeight ?? 0) + 2;
        if (heading) next.add(heading);
        const body = panel.querySelector<HTMLElement>(BODY);
        const naturalBody = contentHeight(body);
        const preferred = `${Math.min(420, headerHeight + naturalBody)}px`;
        if (
          panel.style.getPropertyValue("--dashboard-panel-preferred-height") !==
          preferred
        )
          panel.style.setProperty(
            "--dashboard-panel-preferred-height",
            preferred,
          );
        if (!body) {
          measurements.push({
            panel,
            header: headerHeight,
            preferred: headerHeight,
          });
          return;
        }
        const item =
          [...body.querySelectorAll<HTMLElement>(ITEM)].find(
            (el) =>
              el.getClientRects().length > 0 &&
              el.getBoundingClientRect().height > 0 &&
              
              el.offsetParent !== null,
          ) ??
          (body.firstElementChild instanceof HTMLElement &&
          body.firstElementChild.offsetParent !== null
            ? body.firstElementChild
            : null);
        if (!item) {
          measurements.push({
            panel,
            header: headerHeight,
            preferred: headerHeight,
          });
          return;
        }
        const card = body.parentElement!;
        const header = card.querySelector(":scope > .ws-card-head");
        next.add(card);
        next.add(item);
        if (header) next.add(header);
        const bounds = panel.getBoundingClientRect();
        const scale =
          panel.offsetWidth > 0 ? bounds.width / panel.offsetWidth : 1;
        if (!scale) return;
        let scrollOffset = 0;
        for (
          let parent = item.parentElement;
          parent && parent !== panel;
          parent = parent.parentElement
        )
          scrollOffset += parent.scrollTop;
        const bottom =
          (item.getBoundingClientRect().bottom - bounds.top) / scale +
          scrollOffset;
        measurements.push({
          panel,
          header: headerHeight,
          preferred: Math.max(
            headerHeight,
            Math.min(
              headerHeight + naturalBody,
              headerHeight +
                Math.min(144, Math.max(96, (bottom - headerHeight) * 3)),
            ),
          ),
        });
      });
      const style = getComputedStyle(viewport);
      const otherChildren = [...viewport.children].filter(
        (el) =>
          el instanceof HTMLElement &&
          !el.hasAttribute("data-dashboard-panel") &&
          getComputedStyle(el).position !== "absolute",
      ) as HTMLElement[];
      for (const child of otherChildren) next.add(child);
      const budget = Math.max(
        0,
        viewport.clientHeight -
          (parseFloat(style.paddingTop) || 0) -
          (parseFloat(style.paddingBottom) || 0) -
          (parseFloat(style.rowGap) || 0) *
            Math.max(0, panels.length + otherChildren.length - 1) -
          otherChildren.reduce((sum, el) => sum + el.offsetHeight, 0),
      );
      const headers = measurements.reduce((sum, item) => sum + item.header, 0);
      const extra = measurements.reduce(
        (sum, item) => sum + item.preferred - item.header,
        0,
      );
      const overflow = budget < headers + extra;
      if (viewport.dataset.overflow !== String(overflow)) viewport.dataset.overflow = String(overflow);
      for (const item of measurements) {
        const height = `${Math.floor(item.preferred)}px`;
        if (item.panel.style.getPropertyValue(MIN_HEIGHT) !== height)
          item.panel.style.setProperty(MIN_HEIGHT, height);
      }
      for (const el of observed) if (!next.has(el)) resize.unobserve(el);
      for (const el of next) if (!observed.has(el)) resize.observe(el);
      observed = next;
    };
    const frames = createFrameCoalescer(measure);
    const mutations = new MutationObserver(schedule);
    mutations.observe(viewport, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["data-open", "aria-expanded", "hidden"],
    });
    measure();
    return () => {
      frames.cancel();
      resize.disconnect();
      mutations.disconnect();
    };
  }, [root]);
  useSyncExternalStore(subscribe, noSnapshot, noSnapshot);
}
