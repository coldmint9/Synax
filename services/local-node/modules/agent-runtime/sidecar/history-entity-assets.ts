import { logger } from "../../../infrastructure/runtime/logger.js";
import { runtimeAssets } from "./runtime-asset-repository.js";
import { createAsset, readAsset } from "../media-assets.js";
import { isExternalizedRef, type EntityBudgetContext } from "./history-entity-budget.js";


export function sessionEntityBudget(
  sessionId: string,
  projectId: string | undefined,
  filename?: string,
): EntityBudgetContext {
  return {
    sessionId,
    filename,
    externalize: async (hint, bytes) => {
      if (!projectId) throw new Error(`Session ${sessionId} is not loaded; oversized history content cannot be externalized.`);
      const asset = await createAsset(projectId, hint, bytes);
      
      await runtimeAssets.bindAsset(sessionId, asset.id).catch((error) => {
        logger.warn(
          { sessionId, assetId: asset.id, error: String(error) },
          "History asset could not be bound to the session",
        );
      });
      return { assetId: asset.id, size: asset.size };
    },
  };
}









export async function readExternalizedValue(value: unknown): Promise<unknown> {
  if (!isExternalizedRef(value)) return value;
  let text: string;
  try {
    text = (await readAsset(value.assetId)).toString("utf8");
  } catch (error) {
    throw new Error(
      `Externalized history content ${value.assetId} could not be read (${error instanceof Error ? error.message : String(error)}).`,
    );
  }
  if (value.json === false) return text;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}
