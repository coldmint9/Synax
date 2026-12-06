import { externalCommandEnvironment } from "../local-node/infrastructure/runtime/command-environment.js";


export function prepareTestProcessEnvironment(): void {
  const hostRuntime = Boolean(
    process.env.SYNAX_RUNTIME_SIDECAR_SUPERVISOR === "1" ||
    process.env.SYNAX_RUNTIME_SIDECAR_SOCKET,
  );
  const binary = hostRuntime ? undefined : process.env.SYNAX_RUNTIME_SIDECAR_BIN;
  const clean = externalCommandEnvironment();
  for (const key of Object.keys(process.env)) {
    if (!(key in clean)) delete process.env[key];
  }
  
  
  if (binary) process.env.SYNAX_RUNTIME_SIDECAR_BIN = binary;
  delete process.env.DATA_ROOT;
  process.env.NODE_ENV = "test";
  
  
  
  if (!process.env.RUST_LOG) process.env.RUST_LOG = "error";
}
