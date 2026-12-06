import { describe, expect, it } from "vitest";
import {
  DEFAULT_GITHUB_PROXY,
  githubDownloadUrl,
  githubDownloadUrls,
} from "./github-download.js";

describe("GitHub download routing", () => {
  const release = "https://github.com/owner/repo/releases/download/v1/tool.zip";

  it("uses gh-proxy by default", () => {
    expect(githubDownloadUrl(release, {})).toBe(
      `${DEFAULT_GITHUB_PROXY}${release}`,
    );
  });

  it("allows an explicit mirror", () => {
    expect(
      githubDownloadUrl(release, {
        SYNAX_GITHUB_PROXY: "https://mirror.example/",
      }),
    ).toBe(`https://mirror.example/${release}`);
  });

  it("allows direct GitHub downloads when explicitly requested", () => {
    expect(githubDownloadUrl(release, { SYNAX_GITHUB_PROXY: "direct" })).toBe(
      release,
    );
    expect(githubDownloadUrl(release, { SYNAX_GITHUB_PROXY: "off" })).toBe(
      release,
    );
  });

  it("does not alter non-GitHub URLs", () => {
    expect(githubDownloadUrl("https://example.com/tool.zip", {})).toBe(
      "https://example.com/tool.zip",
    );
  });

  it("keeps direct GitHub as a fallback behind the mirror", () => {
    expect(githubDownloadUrls(release, {})).toEqual([
      `${DEFAULT_GITHUB_PROXY}${release}`,
      release,
    ]);
    expect(githubDownloadUrls(release, { SYNAX_GITHUB_PROXY: "off" })).toEqual([
      release,
    ]);
    expect(githubDownloadUrls("https://example.com/tool.zip", {})).toEqual([
      "https://example.com/tool.zip",
    ]);
  });
});
