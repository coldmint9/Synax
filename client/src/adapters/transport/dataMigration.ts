import type { MigrationSnapshot } from "../../../../services/local-node/infrastructure/runtime/v2-migration/contracts";

import { apiFetch } from "./origin";

const BASE = "/api/data-migration";

async function request(path: string, init?: RequestInit): Promise<MigrationSnapshot> {
  const response = await apiFetch(`${BASE}${path}`, {
    headers: { "Content-Type": "application/json" },
    ...init,
  });
  if (!response.ok) {
    throw new Error(`Data migration API error ${response.status}`);
  }
  const body = (await response.json()) as { migration?: MigrationSnapshot };
  if (!body.migration) throw new Error("Data migration API returned no snapshot");
  return body.migration;
}

export const dataMigrationApi = {
  






  status: () => request(""),
  
  start: () => request("/start", { method: "POST" }),
};
