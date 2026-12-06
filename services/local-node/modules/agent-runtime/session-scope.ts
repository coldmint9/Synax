










export function isChatSessionId(id: unknown): id is string {
  return typeof id === "string" && id.length > 0 && !id.includes(":");
}
