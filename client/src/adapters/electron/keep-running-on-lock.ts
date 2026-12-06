





export interface DesktopKeepRunningApi {
  setKeepRunningOnLock?: (enabled: boolean) => Promise<boolean>;
}

export function desktopKeepRunningApi(): DesktopKeepRunningApi | undefined {
  const api = (window as Window & { electronAPI?: DesktopKeepRunningApi })
    .electronAPI;
  return typeof api?.setKeepRunningOnLock === "function" ? api : undefined;
}

export async function applyKeepRunningOnLock(enabled: boolean): Promise<void> {
  await desktopKeepRunningApi()?.setKeepRunningOnLock?.(enabled === true);
}
