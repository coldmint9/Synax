import path from "node:path";
import { systemTerminalShell } from "../../../infrastructure/terminals/terminal-shell.js";
import type { TransportProfile } from "../transport-types.js";
import { requireExecutable } from "./executable.js";





export const localShellProfile: TransportProfile = {
  id: "local-shell",
  drivability: "structured",
  capabilities: {
    tty: true,
    resize: true,
    sentinel: true,
    promptHints: [],
    secretSinks: [],
    multiplex: false,
  },
  build(input) {
    const shell = requireExecutable(systemTerminalShell());
    return {
      shell,
      shellArgs: ["-l"],
      cwd: input.cwd,
      env: input.env,
      title: input.title?.trim() || "Local shell",
      subtitle: `${path.basename(shell)} -l`,
    };
  },
};
