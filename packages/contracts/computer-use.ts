export const COMPUTER_USE_HELPER_BUNDLE_ID = 'com.synax.computer-use';

export function computerUseHelperExecutableName(platform: NodeJS.Platform): string {
  return platform === 'win32' ? 'synax-computer-use.exe' : 'synax-computer-use';
}

export const COMPUTER_USE_HELPER_MACOS_APP_NAME = 'Synax Computer Use.app';

export const COMPUTER_USE_HELPER_RESOURCE_DIR = 'synax-computer-use-dist';

export const COMPUTER_USE_ENV_PREFIX = 'SYNAX_COMPUTER_USE_';

export const COMPUTER_USE_LEGACY_ENV_PREFIX = 'SYNAX_CUA_';

export const COMPUTER_USE_ENV_KEYS = {
  bundleId: 'BUNDLE_ID',
  driverPath: 'DRIVER_PATH',
  generation: 'GENERATION',
  helperPath: 'HELPER_PATH',
  helperRoot: 'HELPER_ROOT',
  allowForeground: 'ALLOW_FOREGROUND',
  allowBrowserLaunch: 'ALLOW_BROWSER_LAUNCH',
} as const;

export type ComputerUseEnvKey = keyof typeof COMPUTER_USE_ENV_KEYS;

export function readComputerUseEnv(
  key: ComputerUseEnvKey,
  env: NodeJS.ProcessEnv = process.env,
): string | undefined {
  const suffix = COMPUTER_USE_ENV_KEYS[key];
  const current = env[`${COMPUTER_USE_ENV_PREFIX}${suffix}`];
  if (current !== undefined && current !== '') return current;
  const legacy = env[`${COMPUTER_USE_LEGACY_ENV_PREFIX}${suffix}`];
  return legacy !== undefined && legacy !== '' ? legacy : undefined;
}

export const COMPUTER_USE_EXIT_CODES = {

  permission: 78,

  unavailable: 69,
} as const;

export const CUA_SDK_VERSION = '0.30.2';

export const CUA_GENERATION_FLAG = '--generation';

export const CUA_VERSION_FLAG = '--version';

export const CUA_HELPER_BUNDLE_ID = COMPUTER_USE_HELPER_BUNDLE_ID;

export function cuaHelperExecutableName(platform: NodeJS.Platform): string {
  return computerUseHelperExecutableName(platform);
}

export const CUA_HELPER_MACOS_APP_NAME = COMPUTER_USE_HELPER_MACOS_APP_NAME;

export const CUA_HELPER_RESOURCE_DIR = COMPUTER_USE_HELPER_RESOURCE_DIR;

export const CUA_EXIT_CODES = COMPUTER_USE_EXIT_CODES;
