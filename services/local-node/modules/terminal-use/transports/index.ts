import type { TerminalTransport } from "../../../../../packages/contracts/terminal-session.js";
import { TerminalUseError } from "../errors.js";
import type { TransportProfile } from "../transport-types.js";
import { containerProfile } from "./container.js";
import { localShellProfile } from "./local-shell.js";
import { programProfile } from "./program.js";
import { sshProfile } from "./ssh.js";

export const terminalTransportProfiles: readonly TransportProfile[] = [
  localShellProfile,
  sshProfile,
  containerProfile,
  programProfile,
];


export function transportProfile(id: TerminalTransport): TransportProfile {
  const profile = terminalTransportProfiles.find((item) => item.id === id);
  if (!profile)
    throw new TerminalUseError("TRANSPORT_UNSUPPORTED", `Transport "${id}" is not available yet.`, 501, {
      transport: id,
    });
  return profile;
}
