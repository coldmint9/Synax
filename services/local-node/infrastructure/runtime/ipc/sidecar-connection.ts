import { RuntimeSidecarClient } from "./sidecar-client.js";

interface SidecarConnection {
  socketPath: string;
  token: string;
  client: RuntimeSidecarClient;
}

function cachedConnection(): () => RuntimeSidecarClient | null {
  let connection: SidecarConnection | undefined;
  return () => {
    const socketPath = process.env.SYNAX_RUNTIME_SIDECAR_SOCKET;
    const token = process.env.SYNAX_RUNTIME_SIDECAR_TOKEN;
    if (!socketPath || !token) {
      connection?.client.close();
      connection = undefined;
      return null;
    }
    if (!connection || connection.socketPath !== socketPath || connection.token !== token) {
      connection?.client.close();
      connection = { socketPath, token, client: new RuntimeSidecarClient({ socketPath, token }) };
    }
    return connection.client;
  };
}

const repositoryConnection = cachedConnection();
export const runtimeDataClient = cachedConnection();

export const runtimeControlClient = cachedConnection();

export function runtimeClient(): RuntimeSidecarClient {
  const client = repositoryConnection();
  if (!client) throw new Error("Rust runtime connection is not ready.");
  return client;
}
