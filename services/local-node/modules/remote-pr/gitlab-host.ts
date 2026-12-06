const HOST_PATTERN = /^[a-z0-9.-]+(?::[0-9]+)?$/;





export function normalizeGitLabHost(value: string): string {
  const withoutScheme = value
    .trim()
    .toLowerCase()
    .replace(/^[a-z][a-z0-9+.-]*:\/\//, "");
  const host = withoutScheme.split(/[/?#]/, 1)[0] ?? "";
  if (!HOST_PATTERN.test(host)) return "";
  if (host.startsWith(".") || host.endsWith(".")) return "";
  try {
    return new URL(`https://${host}`).host;
  } catch {
    return "";
  }
}
