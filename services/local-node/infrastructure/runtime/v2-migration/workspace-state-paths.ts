
export const WORKSPACE_REGISTRY = "projects.json";

export const PROJECT_SETTINGS_DIR = "project-settings";


export function isWorkspaceState(relative: string): boolean {
  if (relative === WORKSPACE_REGISTRY) return true;
  const segments = relative.split("/");
  return (
    segments.length === 2 &&
    segments[0] === PROJECT_SETTINGS_DIR &&
    settingsId(segments[1]) !== null
  );
}


export function settingsId(name: string): string | null {
  if (!name.endsWith(".json")) return null;
  try {
    return decodeURIComponent(name.slice(0, -".json".length));
  } catch {
    return null;
  }
}
