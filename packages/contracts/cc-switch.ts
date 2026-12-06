import type { ApiFormat } from "./runtime-config.js";

export type CcSwitchConflictKind = "none" | "duplicate-id" | "same-name" | "same-endpoint";

export type CcSwitchConflictPolicy = "skip" | "replace" | "copy";

export interface CcSwitchImportItem {
  key: string;
  appType: string;
  label: string;
  baseUrl: string;
  apiFormat: ApiFormat;
  apiKeyMasked: string;
  declaredModels: string[];
  defaultModel: string;
  conflict: CcSwitchConflictKind;
  conflictProviderId?: string;
  selectable: boolean;
  reason?: string;
  warnings: string[];
}

export interface CcSwitchSkippedProvider {
  key: string;
  appType: string;
  label: string;
  reason: string;
}

export interface CcSwitchImportAction {
  providerId: string;
  label: string;
  action: "created" | "updated" | "skipped";
  reason?: string;
}
