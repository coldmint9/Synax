import type { ComputerUseSettings } from "../../../../packages/contracts/project-settings.js";
export type { ComputerUseSettings, ComputerUseStrategy } from "../../../../packages/contracts/project-settings.js";

export const DEFAULT_COMPUTER_USE_SETTINGS: ComputerUseSettings = {
  enabled: false,
  strategy: 'auto',
  perception: 'disabled',
};

export function resolveComputerUseStrategy(settings: ComputerUseSettings = DEFAULT_COMPUTER_USE_SETTINGS): 'direct' | 'jev' | 'disabled' {
  if (settings.enabled !== true) return 'disabled';
  if (settings.strategy === 'direct') return 'direct';
  
  return settings.jev?.enabled ? 'jev' : 'direct';
}





export function describeComputerUseStrategyMismatch(
  settings: ComputerUseSettings = DEFAULT_COMPUTER_USE_SETTINGS,
): string | null {
  if (settings.enabled !== true || settings.strategy !== 'jev' || settings.jev?.enabled) return null;
  return 'Computer Use is set to Jev, but the Jev connection is not enabled, so Direct Cua runs instead. Enable the Jev connection under Settings -> Computer Use to use the Jev planner.';
}






export function mergeComputerUseSettings(
  globalSettings: ComputerUseSettings | undefined,
  projectSettings: ComputerUseSettings | undefined,
): ComputerUseSettings {
  const defaults = DEFAULT_COMPUTER_USE_SETTINGS;
  const global: ComputerUseSettings = { ...defaults, ...globalSettings, enabled: globalSettings?.enabled === true };
  if (!projectSettings) return global;
  const jev = projectSettings.jev ?? global.jev;
  return {
    enabled: global.enabled && projectSettings.enabled !== false,
    strategy:
      projectSettings.strategy === defaults.strategy
        ? global.strategy
        : projectSettings.strategy,
    perception:
      projectSettings.perception === defaults.perception
        ? global.perception
        : projectSettings.perception,
    ...(jev ? { jev } : {}),
  };
}
