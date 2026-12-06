import type { RuntimeAsset, RuntimeContentPart } from "./content-parts.js";
import { getAsset } from "./media-assets.js";

type EngineContentPart =
  | Extract<RuntimeContentPart, { type: "text" }>
  | (Exclude<RuntimeContentPart, { type: "text" }> &
      Pick<RuntimeAsset, "filename" | "mediaType" | "size">);


export function bridgeEngineParts(
  parts: RuntimeContentPart[],
  projectId: string,
): EngineContentPart[] {
  return parts.map((part) => {
    if (part.type === "text") return part;
    const { filename, mediaType, size } = getAsset(part.assetId, projectId);
    return { ...part, filename, mediaType, size };
  });
}
