








export const CUA_CONNECTION_REQUEST_MESSAGE = "synax:cua-connection-request";

export function isCuaConnectionRequest(message: unknown): boolean {
  if (!message || typeof message !== "object") return false;
  return (
    (message as { type?: unknown }).type === CUA_CONNECTION_REQUEST_MESSAGE
  );
}
