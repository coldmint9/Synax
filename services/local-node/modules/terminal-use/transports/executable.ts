import fs from "node:fs";
import path from "node:path";
import { validateTerminalShellPath } from "../../../infrastructure/terminals/terminal-shell.js";
import { TerminalUseError } from "../errors.js";





export function resolveExecutable(command: string, env: NodeJS.ProcessEnv = process.env): string | undefined {
  const names =
    process.platform === "win32" && !/\.(?:exe|cmd|bat|com)$/i.test(command)
      ? [`${command}.exe`, command]
      : [command];
  const directories =
    command.includes("/") || command.includes("\\")
      ? [""]
      : (env.PATH ?? "").split(path.delimiter).filter((entry) => entry && path.isAbsolute(entry));
  for (const directory of directories)
    for (const name of names) {
      const candidate = directory ? path.join(directory, name) : name;
      try {
        if (!fs.statSync(candidate).isFile()) continue;
        fs.accessSync(candidate, process.platform === "win32" ? fs.constants.F_OK : fs.constants.X_OK);
        return fs.realpathSync(candidate);
      } catch {
        
      }
    }
  return undefined;
}





export function requireExecutable(command: string): string {
  const resolved = resolveExecutable(command);
  if (!resolved)
    throw new TerminalUseError("PROFILES_UNAVAILABLE", `${command} is not installed or not executable.`, 503, {
      executable: command,
    });
  try {
    validateTerminalShellPath(resolved);
  } catch (error) {
    throw new TerminalUseError(
      "PROFILES_UNAVAILABLE",
      error instanceof Error ? error.message : `${command} is not executable.`,
      503,
      { executable: command },
    );
  }
  return resolved;
}
