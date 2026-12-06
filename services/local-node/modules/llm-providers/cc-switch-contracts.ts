import type { CcSwitchImportItem, CcSwitchSkippedProvider } from "../../../../packages/contracts/cc-switch.js";
export type {
  CcSwitchConflictKind,
  CcSwitchConflictPolicy,
  CcSwitchImportItem,
  CcSwitchSkippedProvider,
  CcSwitchImportAction,
} from "../../../../packages/contracts/cc-switch.js";

import type { ApiFormat } from "../../infrastructure/runtime/config/config-types.js";








export const CC_SWITCH_SUPPORTED_APPS = ["claude", "codex"] as const;
export type CcSwitchAppType = (typeof CC_SWITCH_SUPPORTED_APPS)[number];

export function isSupportedCcSwitchApp(appType: string): appType is CcSwitchAppType {
  return (CC_SWITCH_SUPPORTED_APPS as readonly string[]).includes(appType);
}


export interface CcSwitchProviderRecord {
  appType: string;
  id: string;
  name: string;
  category: string | null;
  isCurrent: boolean;
  settingsConfig: unknown;
  meta: Record<string, unknown>;
}

export interface CcSwitchModelCandidate {
  id: string;
  contextLimit?: number;
  inputModalities?: Array<"text" | "image" | "audio" | "video" | "file">;
  outputModalities?: Array<"text" | "image" | "audio" | "video" | "file">;
}


export interface CcSwitchProviderCandidate {
  
  key: string;
  appType: CcSwitchAppType;
  sourceId: string;
  label: string;
  baseUrl: string;
  apiFormat: ApiFormat;
  
  apiKey: string;
  apiKeyMasked: string;
  models: CcSwitchModelCandidate[];
  defaultModel: string;
  warnings: string[];
}

export interface CcSwitchPreview {
  available: boolean;
  sourcePath: string;
  items: CcSwitchImportItem[];
  unsupported: CcSwitchSkippedProvider[];
  warnings: string[];
}
