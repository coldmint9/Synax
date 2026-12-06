import path from "node:path";












export type DesktopProfile = "development" | "release";


export const DEVELOPMENT_USER_DATA_DIR_NAME = "Synax Dev";
export const DEVELOPMENT_DATA_ROOT_DIR_NAME = "desktop-dev";

export const RELEASE_DATA_ROOT_DIR_NAME = "v3";

const USER_DATA_DIR_SWITCH = "--user-data-dir";

export interface DesktopProfileInput {
  isPackaged: boolean;
  
  appDataDir: string;
  
  homeDir: string;
  env?: NodeJS.ProcessEnv;
  argv?: readonly string[];
}

export interface ResolvedDesktopProfile {
  profile: DesktopProfile;
  
  userDataDir: string | null;
  dataRoot: string;
}

function hasUserDataDirSwitch(argv: readonly string[]): boolean {
  return argv.some(
    (arg) => arg === USER_DATA_DIR_SWITCH || arg.startsWith(`${USER_DATA_DIR_SWITCH}=`),
  );
}

export function resolveDesktopProfile(
  input: DesktopProfileInput,
): ResolvedDesktopProfile {
  const env = input.env ?? process.env;
  const profile: DesktopProfile = input.isPackaged ? "release" : "development";
  const userDataDir = hasUserDataDirSwitch(input.argv ?? [])
    ? null
    : env.SYNAX_USER_DATA_DIR
      ? path.resolve(env.SYNAX_USER_DATA_DIR)
      : profile === "development"
        ? path.join(input.appDataDir, DEVELOPMENT_USER_DATA_DIR_NAME)
        : null;
  
  const dataRoot = env.DATA_ROOT
    ? path.resolve(env.DATA_ROOT)
    : path.join(
        input.homeDir,
        ".synax",
        profile === "development"
          ? DEVELOPMENT_DATA_ROOT_DIR_NAME
          : RELEASE_DATA_ROOT_DIR_NAME,
      );
  return { profile, userDataDir, dataRoot };
}
