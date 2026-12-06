import path from "node:path";
import { describe, expect, it } from "vitest";
import { resolveDesktopProfile } from "./app-profile.js";

const appDataDir = path.join(path.sep, "test", "appData");
const homeDir = path.join(path.sep, "test", "home");

function resolve(
  isPackaged: boolean,
  env: NodeJS.ProcessEnv = {},
  argv: readonly string[] = [],
) {
  return resolveDesktopProfile({ isPackaged, appDataDir, homeDir, env, argv });
}

describe("resolveDesktopProfile", () => {
  it("gives the development app its own user data directory and data root", () => {
    expect(resolve(false)).toEqual({
      profile: "development",
      userDataDir: path.join(appDataDir, "Synax Dev"),
      dataRoot: path.join(homeDir, ".synax", "desktop-dev"),
    });
  });

  it("leaves the installed app on Electron's default user data directory", () => {
    expect(resolve(true)).toEqual({
      profile: "release",
      userDataDir: null,
      dataRoot: path.join(homeDir, ".synax", "v3"),
    });
  });

  it("never lets the two profiles share a user data directory or data root", () => {
    const development = resolve(false);
    const release = resolve(true);
    expect(development.userDataDir).not.toBe(release.userDataDir);
    expect(development.dataRoot).not.toBe(release.dataRoot);
  });

  it("keeps an explicit --user-data-dir switch, which E2E isolation relies on", () => {
    const profileDir = path.join(path.sep, "test", "profile");
    expect(
      resolve(false, {}, [`--user-data-dir=${profileDir}`]).userDataDir,
    ).toBeNull();
    expect(resolve(false).userDataDir).not.toBeNull();
  });

  it("keeps the two-token form of the --user-data-dir switch", () => {
    const profileDir = path.join(path.sep, "test", "profile");
    expect(
      resolve(false, {}, ["--user-data-dir", profileDir]).userDataDir,
    ).toBeNull();
  });

  it("honors an explicit SYNAX_USER_DATA_DIR in either profile", () => {
    const override = path.join(path.sep, "test", "override");
    expect(resolve(false, { SYNAX_USER_DATA_DIR: override }).userDataDir).toBe(
      override,
    );
    expect(resolve(true, { SYNAX_USER_DATA_DIR: override }).userDataDir).toBe(
      override,
    );
  });

  it("honors DATA_ROOT in either profile", () => {
    const dataRoot = path.join(path.sep, "test", "data-root");
    expect(resolve(false, { DATA_ROOT: dataRoot }).dataRoot).toBe(dataRoot);
    expect(resolve(true, { DATA_ROOT: dataRoot }).dataRoot).toBe(dataRoot);
  });
});
