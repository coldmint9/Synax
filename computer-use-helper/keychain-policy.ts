





















export const KEYCHAIN_FREE_ARG = '--use-mock-keychain';


export const ALLOW_DRIVER_BROWSER_LAUNCH_ENV = 'SYNAX_COMPUTER_USE_ALLOW_BROWSER_LAUNCH';


export const CHROMIUM_BUNDLE_IDS: readonly string[] = [
  'com.google.Chrome',
  'com.google.Chrome.beta',
  'com.google.Chrome.canary',
  'com.google.Chrome.dev',
  'com.microsoft.edgemac',
  'com.microsoft.edgemac.Beta',
  'org.chromium.Chromium',
  'com.brave.Browser',
  'com.brave.Browser.beta',
];


const CHROMIUM_NAME = /google chrome|chrome|chromium|microsoft edge|brave/i;

export const DRIVER_BROWSER_LAUNCH_BLOCKED = [
  'Driver-owned browser launch refused: the driver starts that Chrome itself, and a Chrome started by another process stores its safe-storage key in the macOS Keychain, which raises 「找不到用于储存"Chrome"的钥匙串」 on every launch.',
  'Attach to a browser that is already running instead (browser_prepare with pid and no allow_launch), or use the browser.* tools for isolated web automation.',
  `Set ${ALLOW_DRIVER_BROWSER_LAUNCH_ENV}=1 to re-enable driver-owned launches.`,
].join(' ');

export const DEFAULT_PROFILE_LAUNCH_BLOCKED = [
  'Chrome launch refused: without its own --user-data-dir this reuses the real profile, whose cookies and passwords are encrypted with the Keychain key.',
  'A Chrome started by Synax has no launch-context Keychain, so it raises 「找不到用于储存"Chrome"的钥匙串」, and forcing the mock keychain would leave the existing profile data unreadable.',
  'Use the browser.* tools for isolated web automation, or open Chrome yourself and let browser_prepare attach with its pid.',
].join(' ');

export interface KeychainPolicyOptions {
  
  allowDriverBrowserLaunch?: boolean;
}

export type KeychainDecision =
  | { allow: true; args: Record<string, unknown> }
  | { allow: false; message: string };

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

const USER_DATA_DIR_PREFIX = '--user-data-dir=';

function additionalArgs(args: Record<string, unknown>): string[] {
  const value = args.additional_arguments;
  return Array.isArray(value)
    ? value.filter((entry): entry is string => typeof entry === 'string')
    : [];
}


export function isChromiumTarget(args: Record<string, unknown>): boolean {
  const bundleId = text(args.bundle_id);
  if (bundleId) return CHROMIUM_BUNDLE_IDS.includes(bundleId) || /chrom/i.test(bundleId);
  const name = text(args.name);
  return name.length > 0 && CHROMIUM_NAME.test(name);
}


export function hasIsolatedProfile(args: Record<string, unknown>): boolean {
  return additionalArgs(args).some(
    (arg) => arg.startsWith(USER_DATA_DIR_PREFIX) && arg.length > USER_DATA_DIR_PREFIX.length,
  );
}


export function withKeychainFreeArgs(existing: unknown): string[] {
  const args = Array.isArray(existing)
    ? existing.filter((value): value is string => typeof value === 'string')
    : [];
  return args.includes(KEYCHAIN_FREE_ARG) ? args : [...args, KEYCHAIN_FREE_ARG];
}


export function applyKeychainPolicy(
  tool: string,
  args: Record<string, unknown>,
  options: KeychainPolicyOptions = {},
): KeychainDecision {
  if (tool === 'launch_app' && isChromiumTarget(args)) {
    if (!hasIsolatedProfile(args)) return { allow: false, message: DEFAULT_PROFILE_LAUNCH_BLOCKED };
    return {
      allow: true,
      args: {
        ...args,
        additional_arguments: withKeychainFreeArgs(args.additional_arguments),
      },
    };
  }
  if (
    tool === 'browser_prepare' &&
    args.allow_launch === true &&
    !options.allowDriverBrowserLaunch
  )
    return { allow: false, message: DRIVER_BROWSER_LAUNCH_BLOCKED };
  return { allow: true, args };
}
