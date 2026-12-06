






import { DATA_ROOT } from "../env.js";
import { V2MigrationService } from "./service.js";

let singleton: V2MigrationService | null = null;

export function v2MigrationService(): V2MigrationService {
  singleton ??= new V2MigrationService({
    dataRoot: DATA_ROOT,
    version: process.env.SYNAX_VERSION ?? null,
  });
  return singleton;
}


export function resetV2MigrationService(): void {
  singleton = null;
}

export { V2MigrationService } from "./service.js";
export type { V2MigrationOptions } from "./service.js";
export type {
  MigrationCounts,
  MigrationSnapshot,
  MigrationStage,
  MigrationState,
} from "./contracts.js";
