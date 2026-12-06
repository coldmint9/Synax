
















export function skipsBusinessRefresh(pathname: string): boolean {
  return (
    pathname === "/api/health" ||
    pathname === "/api/data-migration" ||
    pathname === "/api/data-migration/start" ||
    pathname === "/api/agent-runtime/storage-upgrade" ||
    pathname.startsWith("/api/logs") ||
    /^\/api\/projects\/[^/]+\/search\/files\/?$/.test(pathname)
  );
}
