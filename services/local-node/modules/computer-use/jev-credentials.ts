import { getGlobalConfigForRuntime } from "../../infrastructure/runtime/config/config-store.js";
import {
  decryptSecret,
  isEncryptedSecret,
} from "../../infrastructure/runtime/config/config-secret.js";

export type JevCredentialSource = "env" | "config" | "provider";

export interface JevCredentials {
  apiKey: string;
  
  baseURL?: string;
  
  model?: string;
  providerId?: string;
  source: JevCredentialSource;
}


function environmentKey(): string | undefined {
  const value = process.env.TYPESAFE_API_KEY?.trim();
  return value ? value : undefined;
}

function jevSettings(): {
  apiKey?: string;
  model?: string | null;
  providerId?: string | null;
} | undefined {
  try {
    return getGlobalConfigForRuntime().computerUse?.jev;
  } catch {
    return undefined;
  }
}

function plainSecret(value: string | undefined | null): string | undefined {
  if (!value) return undefined;
  const plain = isEncryptedSecret(value) ? decryptSecret(value) : value;
  const trimmed = plain?.trim();
  return trimmed ? trimmed : undefined;
}

function storedKey(): string | undefined {
  return plainSecret(jevSettings()?.apiKey);
}


export function configuredJevProviderId(): string | undefined {
  const value = jevSettings()?.providerId?.trim();
  return value ? value : undefined;
}






export function normalizeJevBaseUrl(
  baseUrl: string | undefined | null,
): string | undefined {
  if (!baseUrl) return undefined;
  const trimmed = baseUrl.trim().replace(/\/+$/, "");
  if (!trimmed) return undefined;
  return trimmed.replace(/\/v1$/i, "") || trimmed;
}

function connectionFor(
  providerId: string,
): { apiKey?: string; baseUrl?: string; extra?: Record<string, unknown> } | undefined {
  try {
    return getGlobalConfigForRuntime().providerConnections?.[providerId];
  } catch {
    return undefined;
  }
}








export function resolveJevCredentials(): JevCredentials | null {
  const settings = jevSettings();
  const model = settings?.model?.trim() || undefined;
  const providerId = configuredJevProviderId();

  if (providerId) {
    const connection = connectionFor(providerId);
    const baseURL = normalizeJevBaseUrl(connection?.baseUrl);
    const connectionKey = plainSecret(connection?.apiKey);
    const connectionModel = connection?.extra?.apiFormat === "jev" &&
      typeof connection.extra.model === "string"
      ? connection.extra.model.trim() || undefined
      : undefined;

    let apiKey = connectionKey;
    let source: JevCredentialSource = "provider";
    if (!apiKey) {
      apiKey = environmentKey();
      if (apiKey) source = "env";
    }
    if (!apiKey) {
      apiKey = storedKey();
      if (apiKey) source = "config";
    }
    if (!apiKey) return null;

    return {
      apiKey,
      ...(baseURL ? { baseURL } : {}),
      ...(model || connectionModel ? { model: model ?? connectionModel } : {}),
      providerId,
      source,
    };
  }

  const fromEnvironment = environmentKey();
  if (fromEnvironment)
    return {
      apiKey: fromEnvironment,
      source: "env",
      ...(model ? { model } : {}),
    };
  const fromConfig = storedKey();
  if (fromConfig)
    return {
      apiKey: fromConfig,
      source: "config",
      ...(model ? { model } : {}),
    };
  return null;
}

export function describeJevCredentialSource(): JevCredentialSource | "missing" {
  return resolveJevCredentials()?.source ?? "missing";
}
