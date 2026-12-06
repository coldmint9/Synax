






interface DesktopRestartApi {
  restartApp?: () => Promise<unknown>;
}

function desktopApi(): DesktopRestartApi | undefined {
  return (window as Window & { electronAPI?: DesktopRestartApi }).electronAPI;
}


export function restartAfterMigration(): boolean {
  const api = desktopApi();
  if (!api?.restartApp) return false;
  void api.restartApp().catch(() => undefined);
  return true;
}
