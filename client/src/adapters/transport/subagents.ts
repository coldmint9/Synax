import { jsonRequest } from "./jsonRequest";
import { apiRequest } from "./origin";
import type { CustomSubagent, CustomSubagentInput } from "../../../../services/local-node/modules/agent-runtime/subagent-config";
export type { CustomSubagent, CustomSubagentInput };
const base = "/api/agent-runtime/subagent-templates";




export const subagentsApi = {
  list: () => apiRequest<{ items: CustomSubagent[] }>(base, { silent: true }),
  create: (input: CustomSubagentInput) => apiRequest<{ item: CustomSubagent }>(base, jsonRequest("POST", input, { silent: true })),
  update: (id: string, input: CustomSubagentInput) => apiRequest<{ item: CustomSubagent }>(`${base}/${encodeURIComponent(id)}`, jsonRequest("PUT", input, { silent: true })),
  remove: (id: string) => apiRequest<{ ok: boolean }>(`${base}/${encodeURIComponent(id)}`, { method: "DELETE", silent: true }),
};
