import type { RuntimeContentPart } from "../../adapters/transport/runtimeMedia";
import type { ToolCallView } from "./buildInterleavedTurns";

export type ImageContentPart = Extract<RuntimeContentPart, { type: "image" }>;









export function toolCallImageParts(
  calls: readonly Pick<ToolCallView, "contentParts">[],
): ImageContentPart[] {
  const seen = new Set<string>();
  const parts: ImageContentPart[] = [];
  for (const call of calls) {
    for (const part of call.contentParts ?? []) {
      if (part.type !== "image" || seen.has(part.assetId)) continue;
      seen.add(part.assetId);
      parts.push(part);
    }
  }
  return parts;
}
