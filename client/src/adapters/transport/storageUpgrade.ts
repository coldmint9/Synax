import { apiRequest } from "./origin";

import type { StorageUpgradeStatus } from "../../../../packages/runtime-protocol/wire";

export type StorageUpgradeSnapshot = StorageUpgradeStatus;

const BASE = "/api/agent-runtime/storage-upgrade";

export const storageUpgradeApi = {
  
  status: () =>
    apiRequest<{ upgrade: StorageUpgradeSnapshot }>(BASE, { silent: true }).then(
      (body) => body.upgrade,
    ),
};
