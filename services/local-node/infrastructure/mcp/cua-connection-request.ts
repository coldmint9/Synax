import { postParentMessage } from "../runtime/parent-channel.js";







export const CUA_CONNECTION_REQUEST_MESSAGE = "synax:cua-connection-request";





const REQUEST_INTERVAL_MS = 10_000;

let lastRequestedAt = 0;






export function requestCuaConnection(now = Date.now()): boolean {
  if (now - lastRequestedAt < REQUEST_INTERVAL_MS) return false;
  lastRequestedAt = now;
  return postParentMessage({ type: CUA_CONNECTION_REQUEST_MESSAGE });
}


export function resetCuaConnectionRequest(): void {
  lastRequestedAt = 0;
}
