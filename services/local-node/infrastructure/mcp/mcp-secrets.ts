import type { McpServerConfig } from "../runtime/config/config-types.js";

export function isMaskedMcpValue(value: string): boolean {
  return value === "****" || value.includes("****");
}






export function mergeMcpSecrets(
  next: McpServerConfig[],
  previous: McpServerConfig[],
): McpServerConfig[] {
  const byId = new Map(previous.map((server) => [server.id, server]));
  const mergeMap = (
    incoming: Record<string, string> | undefined,
    existing: Record<string, string> | undefined,
  ): Record<string, string> | undefined => {
    if (!incoming) return undefined;
    const merged: Record<string, string> = {};
    for (const [key, value] of Object.entries(incoming)) {
      if (!isMaskedMcpValue(value)) merged[key] = value;
      else if (existing?.[key] !== undefined) merged[key] = existing[key];
    }
    return merged;
  };
  return next.map((server) => {
    const before = byId.get(server.id);
    if (!before) return server;
    const env = mergeMap(server.env, before.env);
    const headers = mergeMap(server.headers, before.headers);
    return {
      ...server,
      ...(env ? { env } : {}),
      ...(headers ? { headers } : {}),
    };
  });
}
