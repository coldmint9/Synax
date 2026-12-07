import fs from "node:fs";
import os from "node:os";
import path from "node:path";





















export const KEYCHAIN_DIRECTORY = path.join("Library", "Keychains");

export interface ChromiumEnvironmentOverrides {
  
  accountHome?: string | null;
  platform?: NodeJS.Platform;
  
  hasKeychain?: (home: string) => boolean;
}

function isDirectory(target: string): boolean {
  try {
    return fs.statSync(target).isDirectory();
  } catch {
    return false;
  }
}

function hasKeychainDirectory(home: string): boolean {
  return Boolean(home) && isDirectory(path.join(home, KEYCHAIN_DIRECTORY));
}






function accountHomeDirectory(): string | null {
  try {
    const home = os.userInfo().homedir;
    return home && path.isAbsolute(home) ? home : null;
  } catch {
    return null;
  }
}






export function chromiumProcessEnvironment(
  inherited: NodeJS.ProcessEnv = process.env,
  overrides: ChromiumEnvironmentOverrides = {},
): NodeJS.ProcessEnv {
  const platform = overrides.platform ?? process.platform;
  if (platform !== "darwin") return { ...inherited };
  const hasKeychain = overrides.hasKeychain ?? hasKeychainDirectory;
  if (hasKeychain(inherited.HOME ?? "")) return { ...inherited };
  const accountHome =
    overrides.accountHome === undefined
      ? accountHomeDirectory()
      : overrides.accountHome;
  if (!accountHome || !hasKeychain(accountHome)) return { ...inherited };
  
  return { ...inherited, HOME: accountHome, CFFIXED_USER_HOME: accountHome };
}
