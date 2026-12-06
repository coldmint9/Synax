export const WORKBENCH_VIEW_PARAM = "view";
export const WORKBENCH_BOARD_VIEW = "board";

export type WorkbenchMainView = "chat" | "board";

export function isWorkbenchWorkPath(pathname: string): boolean {
  return (
    pathname.includes("/sessions") ||
    pathname === "/flow" ||
    pathname === "/flow/"
  );
}

export function isFlowWorkbenchPath(pathname: string): boolean {
  return pathname === "/flow" || pathname === "/flow/";
}

export function isSessionsWorkbenchPath(pathname: string): boolean {
  return pathname.includes("/sessions");
}

export function readWorkbenchMainView(_search: string): WorkbenchMainView {
  return "chat";
}

export function workbenchViewSearch(
  search: string,
  view: WorkbenchMainView,
): string {
  const params = new URLSearchParams(
    search.startsWith("?") ? search.slice(1) : search,
  );
  if (view === "board") params.set(WORKBENCH_VIEW_PARAM, WORKBENCH_BOARD_VIEW);
  else params.delete(WORKBENCH_VIEW_PARAM);
  const query = params.toString();
  return query ? `?${query}` : "";
}


export function applyWorkbenchView(
  href: string,
  view: WorkbenchMainView,
): string {
  const q = href.indexOf("?");
  const path = q >= 0 ? href.slice(0, q) : href;
  const search = q >= 0 ? href.slice(q) : "";
  return `${path}${workbenchViewSearch(search, view)}`;
}

export function preserveWorkbenchView(href: string, currentSearch: string): string {
  return applyWorkbenchView(href, readWorkbenchMainView(currentSearch));
}


export type WorkbenchNavPanel =
  | "sessions"
  | "git"
  | "settings";

export function resolveWorkbenchNavPanel(
  pathname: string,
): WorkbenchNavPanel | null {
  if (isWorkbenchWorkPath(pathname)) return "sessions";
  if (pathname.includes("/git")) return "git";
  if (pathname === "/settings" || pathname.includes("/settings")) return "settings";
  return null;
}
