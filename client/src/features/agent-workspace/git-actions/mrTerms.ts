import type { PrProvider } from "../../../adapters/transport/remotePr";



export interface MergeRequestTerms {
  platform: "GitLab" | "GitHub";
  
  short: "MR" | "PR";
  request: "合并请求" | "拉取请求";
  
  symbol: "!" | "#";
  
  full: string;
}



export function mergeRequestTerms(provider?: PrProvider): MergeRequestTerms {
  if (provider === "github")
    return {
      platform: "GitHub",
      short: "PR",
      request: "拉取请求",
      symbol: "#",
      full: "GitHub PR",
    };
  return {
    platform: "GitLab",
    short: "MR",
    request: "合并请求",
    symbol: "!",
    full: "GitLab MR",
  };
}


export function mergeRequestRef(
  terms: MergeRequestTerms,
  number: number,
): string {
  return `${terms.short} ${terms.symbol}${number}`;
}
