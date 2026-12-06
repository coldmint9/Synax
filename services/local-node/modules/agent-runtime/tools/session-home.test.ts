import { mkdtemp, mkdir, rm, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  CUA_DRIVER_SOCKET_SUFFIX,
  SESSION_HOME_NAME_MAX_LENGTH,
  sessionCacheRoot,
  sessionHomeDir,
  sessionHomeName,
  sessionCommandEnvironment,
} from "./session-home.js";


const REAL_SESSION_ID = "ars_e7e687c5b99744acba34e1651b6175d1";

const SUN_PATH_LIMIT = 104;




const STOCK_DATA_ROOT = "/Users/example/.synax";

describe("sessionHomeName", () => {
  it("keeps short filesystem-safe ids readable", () => {
    expect(sessionHomeName("chat-42")).toBe("chat-42");
    expect(sessionHomeName("  abc  ")).toBe("abc");
  });

  it("compresses a long session id into a bounded, stable name", () => {
    const name = sessionHomeName(REAL_SESSION_ID);
    expect(name).toHaveLength(SESSION_HOME_NAME_MAX_LENGTH);
    expect(name).toMatch(/^[a-f0-9]+$/);
    expect(sessionHomeName(REAL_SESSION_ID)).toBe(name);
    expect(sessionHomeName(`${REAL_SESSION_ID}x`)).not.toBe(name);
  });

  it("never yields a traversal or separator name", () => {
    for (const id of ["../escape", "a/b", "..", ".", "", "   "]) {
      const name = sessionHomeName(id);
      expect(name).not.toContain("/");
      expect(name).not.toBe(".");
      expect(name).not.toBe("..");
      expect(name.length).toBeLessThanOrEqual(SESSION_HOME_NAME_MAX_LENGTH);
    }
  });
});

it("retains existing Rust toolchains and caches while isolating the session HOME", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "synax-toolchain-home-"));
  try {
    await mkdir(path.join(root, ".cargo"));
    await mkdir(path.join(root, ".rustup"));
    const inherited = { HOME: root, PATH: "/bin" };
    const env = sessionCommandEnvironment(path.join(root, "session"), inherited);
    expect(env).toMatchObject({ HOME: path.join(root, "session"), CARGO_HOME: path.join(root, ".cargo"), RUSTUP_HOME: path.join(root, ".rustup"), PATH: "/bin" });
    expect(inherited).toEqual({ HOME: root, PATH: "/bin" });
    expect(sessionCommandEnvironment("/session", inherited, false)).toEqual({ HOME: "/session", PATH: "/bin" });
    expect(sessionCommandEnvironment("/session", { ...inherited, CARGO_HOME: "/custom/cargo", RUSTUP_HOME: "/custom/rustup" }))
      .toMatchObject({ HOME: "/session", CARGO_HOME: "/custom/cargo", RUSTUP_HOME: "/custom/rustup" });
    expect(sessionCommandEnvironment("/session", { HOME: path.join(root, "missing") })).toEqual({ HOME: "/session" });
  } finally { await rm(root, { recursive: true, force: true }); }
});

describe("shared package caches", () => {
  it("points content addressed stores at one cache root per data root", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "synax-shared-cache-"));
    try {
      await mkdir(path.join(root, ".cargo"));
      const cacheRoot = sessionCacheRoot(root);
      const env = sessionCommandEnvironment(
        path.join(root, "agent-home", "abc"),
        { HOME: root, PATH: "/bin" },
        true,
        cacheRoot,
      );
      expect(env).toMatchObject({
        
        HOME: path.join(root, "agent-home", "abc"),
        npm_config_cache: path.join(cacheRoot, "npm"),
        npm_config_store_dir: path.join(cacheRoot, "pnpm-store"),
        
        pnpm_config_store_dir: path.join(cacheRoot, "pnpm-store"),
        pnpm_config_cache_dir: path.join(cacheRoot, "pnpm-cache"),
        UV_CACHE_DIR: path.join(cacheRoot, "uv"),
        PIP_CACHE_DIR: path.join(cacheRoot, "pip"),
        GOMODCACHE: path.join(cacheRoot, "go-mod"),
        PLAYWRIGHT_BROWSERS_PATH: path.join(cacheRoot, "ms-playwright"),
        
        CARGO_HOME: path.join(root, ".cargo"),
      });
      
      expect(env.RUSTUP_HOME).toBe(path.join(cacheRoot, "rustup"));
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("keeps explicit overrides and skips shared caches off the host", async () => {
    const cacheRoot = "/data/cache";
    const overridden = sessionCommandEnvironment(
      "/session",
      {
        HOME: "/host",
        npm_config_cache: "/custom/npm",
        pnpm_config_store_dir: "/custom/pnpm-store",
      },
      true,
      cacheRoot,
    );
    expect(overridden.npm_config_cache).toBe("/custom/npm");
    expect(overridden.pnpm_config_store_dir).toBe("/custom/pnpm-store");
    expect(overridden.pnpm_config_cache_dir).toBe(
      path.join(cacheRoot, "pnpm-cache"),
    );
    expect(overridden.UV_CACHE_DIR).toBe(path.join(cacheRoot, "uv"));
    
    expect(sessionCommandEnvironment("/session", { HOME: "/host" }, false, cacheRoot)).toEqual({
      HOME: "/session",
    });
  });
});

describe("session home leaves room for the Cua driver socket", () => {
  it("keeps $HOME/Library/Caches/cua-driver/cua-driver.sock under the unix limit", () => {
    
    const rawPath = path.join(
      STOCK_DATA_ROOT,
      "agent-home",
      REAL_SESSION_ID,
      CUA_DRIVER_SOCKET_SUFFIX,
    );
    const fixedPath = path.join(
      STOCK_DATA_ROOT,
      "agent-home",
      sessionHomeName(REAL_SESSION_ID),
      CUA_DRIVER_SOCKET_SUFFIX,
    );

    expect(Buffer.byteLength(rawPath)).toBeGreaterThanOrEqual(SUN_PATH_LIMIT);
    expect(Buffer.byteLength(fixedPath)).toBeLessThan(SUN_PATH_LIMIT);
  });

  it("bounds the suffix it appends to any data root", () => {
    const suffix = path.join(
      "agent-home",
      sessionHomeName(REAL_SESSION_ID),
      CUA_DRIVER_SOCKET_SUFFIX,
    );
    
    expect(Buffer.byteLength(suffix)).toBeLessThanOrEqual(70);
  });

  it("creates the per-session HOME directory on demand", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "synax-session-home-"));
    try {
      const home = await sessionHomeDir(root, REAL_SESSION_ID);
      expect(home).toBe(path.join(root, "agent-home", sessionHomeName(REAL_SESSION_ID)));
      const info = await stat(home);
      expect(info.isDirectory()).toBe(true);
      expect(info.mode & 0o777).toBe(0o700);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
