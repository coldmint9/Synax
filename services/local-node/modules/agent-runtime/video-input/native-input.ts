import type { InputCapabilities } from "../content-parts.js";








export function videoSupportsNative(
  capability: InputCapabilities | undefined,
  mediaType: string,
): boolean {
  if (!capability?.verified || !capability.modalities.includes("video")) return false;
  if (!capability.mediaTypes?.length) return true;
  return capability.mediaTypes.some((pattern) =>
    pattern.endsWith("/*")
      ? mediaType.startsWith(pattern.slice(0, -1))
      : pattern === mediaType,
  );
}
