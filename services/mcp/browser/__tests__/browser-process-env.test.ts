import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  KEYCHAIN_DIRECTORY,
  chromiumProcessEnvironment,
} from "../browser-process-env.js";

const temporary: string[] = [];

function home(resolvesKeychain: boolean): string {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "synax-home-"));
  temporary.push(directory);
  if (resolvesKeychain)
    fs.mkdirSync(path.join(directory, KEYCHAIN_DIRECTORY), { recursive: true });
  return directory;
}

afterEach(() => {
  for (const directory of temporary.splice(0))
    fs.rmSync(directory, { recursive: true, force: true });
});

describe("chromiumProcessEnvironment", () => {
  it("moves Chromium to the account home when the session home has no keychain", () => {
    const sessionHome = home(false);
    const accountHome = home(true);
    const env = chromiumProcessEnvironment(
      { HOME: sessionHome, PATH: "/usr/bin", HTTPS_PROXY: "http://proxy" },
      { platform: "darwin", accountHome },
    );
    expect(env.HOME).toBe(accountHome);
    expect(env.CFFIXED_USER_HOME).toBe(accountHome);
    
    expect(env.PATH).toBe("/usr/bin");
    expect(env.HTTPS_PROXY).toBe("http://proxy");
  });

  it("keeps a home that already resolves a keychain", () => {
    const alreadyResolvable = home(true);
    const env = chromiumProcessEnvironment(
      { HOME: alreadyResolvable },
      { platform: "darwin", accountHome: home(true) },
    );
    expect(env).toEqual({ HOME: alreadyResolvable });
  });

  it("changes nothing when no available home can resolve a keychain", () => {
    const sessionHome = home(false);
    const env = chromiumProcessEnvironment(
      { HOME: sessionHome },
      { platform: "darwin", accountHome: home(false) },
    );
    expect(env).toEqual({ HOME: sessionHome });
  });

  it("changes nothing without an account home to fall back to", () => {
    const sessionHome = home(false);
    const env = chromiumProcessEnvironment(
      { HOME: sessionHome },
      { platform: "darwin", accountHome: null },
    );
    expect(env).toEqual({ HOME: sessionHome });
  });

  it("leaves other platforms alone; their keychain layout differs", () => {
    const sessionHome = home(false);
    const env = chromiumProcessEnvironment(
      { HOME: sessionHome },
      { platform: "linux", accountHome: home(true) },
    );
    expect(env).toEqual({ HOME: sessionHome });
  });

  it("inspects a real directory, so a stale HOME path is not trusted", () => {
    const missing = path.join(os.tmpdir(), "synax-home-that-does-not-exist");
    const accountHome = home(true);
    const env = chromiumProcessEnvironment(
      { HOME: missing },
      { platform: "darwin", accountHome },
    );
    expect(env.HOME).toBe(accountHome);
  });
});
