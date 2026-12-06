import { invalidInput } from "../errors.js";
import type { TransportLaunch, TransportOpenInput, TransportProfile } from "../transport-types.js";
import { requireExecutable } from "./executable.js";






const STRICT_HOST_KEY_OPTIONS = ["-o", "StrictHostKeyChecking=yes"];


export function validateSshTarget(target: string | undefined): string {
  const value = target?.trim() ?? "";
  if (!value) throw invalidInput("transport ssh requires a target such as user@host.");
  if (value.length > 512) throw invalidInput("SSH target is too long (512 characters max).");
  if (value.startsWith("-")) throw invalidInput('SSH target must not start with "-".');
  if (/[\s\0-\x1f\x7f]/.test(value))
    throw invalidInput("SSH target must not contain whitespace or control characters.");
  return value;
}

export function buildSshLaunch(input: TransportOpenInput): TransportLaunch {
  const target = validateSshTarget(input.target);
  return {
    shell: requireExecutable("ssh"),
    shellArgs: [...STRICT_HOST_KEY_OPTIONS, "-tt", target],
    title: input.title?.trim() || target,
    subtitle: `ssh · ${target}`,
  };
}

export const sshProfile: TransportProfile = {
  id: "ssh",
  drivability: "structured",
  capabilities: {
    tty: true,
    resize: true,
    sentinel: true,
    promptHints: ["password:", "Password:", "passphrase", "yes/no"],
    secretSinks: ["stdin"],
    
    multiplex: false,
  },
  build: buildSshLaunch,
};
