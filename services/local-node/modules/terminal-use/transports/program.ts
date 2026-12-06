import path from "node:path";
import { invalidInput } from "../errors.js";
import type { TransportLaunch, TransportOpenInput, TransportProfile } from "../transport-types.js";
import { requireExecutable } from "./executable.js";

export const MAX_PROGRAM_ARGS = 64;
export const MAX_PROGRAM_ARG_LENGTH = 4096;






export function buildProgramLaunch(input: TransportOpenInput): TransportLaunch {
  const argv = input.argv ?? [];
  if (!argv.length) throw invalidInput("transport program requires argv.");
  if (argv.length > MAX_PROGRAM_ARGS) throw invalidInput(`argv accepts at most ${MAX_PROGRAM_ARGS} items.`);
  if (argv.some((part) => typeof part !== "string" || !part.length || part.length > MAX_PROGRAM_ARG_LENGTH || part.includes("\0")))
    throw invalidInput(`argv items must be 1–${MAX_PROGRAM_ARG_LENGTH} characters without NUL.`);
  return {
    shell: requireExecutable(argv[0]),
    shellArgs: argv.slice(1),
    cwd: input.cwd,
    env: input.env,
    title: input.title?.trim() || path.basename(argv[0]),
    subtitle: argv.join(" "),
  };
}

export const programProfile: TransportProfile = {
  id: "program",
  drivability: "interactive",
  capabilities: {
    tty: true,
    resize: true,
    sentinel: false,
    promptHints: [],
    secretSinks: ["env", "stdin"],
    multiplex: false,
  },
  build: buildProgramLaunch,
};
