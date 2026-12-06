import { invalidInput } from "../errors.js";
import type { TransportLaunch, TransportOpenInput, TransportProfile } from "../transport-types.js";
import { requireExecutable } from "./executable.js";

const DEFAULT_CONTAINER_COMMAND = "sh";
const RUNTIME_PREFIX = /^(docker|kubectl|k8s):(.+)$/;

export interface ContainerTarget {
  runtime: "docker" | "kubectl";
  name: string;
}


export function parseContainerTarget(target: string | undefined): ContainerTarget {
  const value = target?.trim() ?? "";
  if (!value) throw invalidInput("transport container requires a container or pod name.");
  const prefixed = RUNTIME_PREFIX.exec(value);
  const runtime = prefixed ? (prefixed[1] === "docker" ? "docker" : "kubectl") : "docker";
  const name = (prefixed ? prefixed[2] : value).trim();
  if (!name || name.length > 256 || name.startsWith("-") || /[\s:\0-\x1f\x7f]/.test(name))
    throw invalidInput("Container name must be a single word without a leading \"-\".");
  return { runtime, name };
}


export function buildContainerLaunch(input: TransportOpenInput): TransportLaunch {
  const { runtime, name } = parseContainerTarget(input.target);
  const command = input.argv?.length ? input.argv : [DEFAULT_CONTAINER_COMMAND];
  if (command.some((part) => typeof part !== "string" || part.includes("\0") || part.length > 4096))
    throw invalidInput("container argv must be strings without NUL.");
  return {
    shell: requireExecutable(runtime),
    shellArgs:
      runtime === "docker"
        ? ["exec", "-it", name, ...command]
        : ["exec", "-it", name, "--", ...command],
    title: input.title?.trim() || name,
    subtitle: `${runtime} · ${name}`,
  };
}

export const containerProfile: TransportProfile = {
  id: "container",
  drivability: "structured",
  capabilities: {
    tty: true,
    resize: true,
    sentinel: true,
    promptHints: [],
    secretSinks: ["stdin"],
    multiplex: false,
  },
  build: buildContainerLaunch,
};
