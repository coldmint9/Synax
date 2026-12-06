




export const DEFAULT_GITHUB_PROXY = "https://gh-proxy.com/";

export function githubDownloadUrl(
  url: string,
  env: NodeJS.ProcessEnv = process.env,
): string {
  if (!url.startsWith("https://github.com/")) return url;
  const configured = env.SYNAX_GITHUB_PROXY?.trim();
  if (configured === "direct" || configured === "off") return url;
  const proxy = configured || DEFAULT_GITHUB_PROXY;
  return `${proxy.replace(/\/+$/, "")}/${url}`;
}






export function githubDownloadUrls(
  url: string,
  env: NodeJS.ProcessEnv = process.env,
): string[] {
  const primary = githubDownloadUrl(url, env);
  return primary === url ? [url] : [primary, url];
}
