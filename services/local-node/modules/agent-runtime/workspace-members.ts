














const hostWorkspaceMembers = new Map<string, string[]>();

const hostUnrestricted = new Set<string>();


export function setHostWorkspaceMembers(
  sessionId: string,
  directories: readonly string[],
): void {
  const seen = new Set<string>();
  const members: string[] = [];
  for (const directory of directories) {
    if (seen.has(directory)) continue;
    seen.add(directory);
    members.push(directory);
  }
  if (members.length === 0) hostWorkspaceMembers.delete(sessionId);
  else hostWorkspaceMembers.set(sessionId, members);
}


export function clearHostWorkspaceMembers(sessionId: string): void {
  hostWorkspaceMembers.delete(sessionId);
}


export function boundWorkspaceMembers(sessionId: string): string[] {
  return hostWorkspaceMembers.get(sessionId) ?? [];
}






export function setHostSandboxUnrestricted(
  sessionId: string,
  unrestricted: boolean,
): void {
  if (unrestricted) hostUnrestricted.add(sessionId);
  else hostUnrestricted.delete(sessionId);
}


export function clearHostSandboxUnrestricted(sessionId: string): void {
  hostUnrestricted.delete(sessionId);
}


export function boundSandboxUnrestricted(sessionId: string): boolean {
  return hostUnrestricted.has(sessionId);
}
