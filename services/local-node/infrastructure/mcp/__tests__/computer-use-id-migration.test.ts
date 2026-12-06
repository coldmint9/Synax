import { afterEach, describe, expect, it } from 'vitest';
import {
  CUA_SERVER_ID,
  LEGACY_CUA_SERVER_ID,
  getRuntimeCuaConfig,
  isCuaServerId,
  isLegacyCuaServerId,
  normalizeCuaToolId,
  setRuntimeCuaConnection,
  stripLegacyCuaMounts,
} from '../runtime-cua-config.js';

afterEach(() => {
  setRuntimeCuaConnection(null);
});

describe('Computer Use server id', () => {
  it('uses the renamed built-in id and keeps the old one recognizable', () => {
    expect(CUA_SERVER_ID).toBe('builtin-synax-computer-use');
    expect(LEGACY_CUA_SERVER_ID).toBe('builtin-cua-driver');
  });

  it('classifies both ids without confusing unrelated servers', () => {
    expect(isCuaServerId(CUA_SERVER_ID)).toBe(true);
    expect(isCuaServerId(LEGACY_CUA_SERVER_ID)).toBe(true);
    expect(isCuaServerId('builtin-serena')).toBe(false);
    expect(isLegacyCuaServerId(LEGACY_CUA_SERVER_ID)).toBe(true);
    expect(isLegacyCuaServerId(CUA_SERVER_ID)).toBe(false);
  });
});

describe('permission pattern migration', () => {
  it('maps a pre-rename tool id forward', () => {
    expect(normalizeCuaToolId('mcp.builtin-cua-driver.list_windows')).toBe(
      'mcp.builtin-synax-computer-use.list_windows',
    );
  });

  it('leaves current and unrelated patterns untouched', () => {
    expect(normalizeCuaToolId('mcp.builtin-synax-computer-use.list_windows')).toBe(
      'mcp.builtin-synax-computer-use.list_windows',
    );
    expect(normalizeCuaToolId('mcp.builtin-serena.search')).toBe(
      'mcp.builtin-serena.search',
    );
    expect(normalizeCuaToolId('*')).toBe('*');
  });

  it('does not rewrite an id that merely contains the legacy string', () => {
    
    expect(normalizeCuaToolId('mcp.builtin-cua-driver-extra.tool')).toBe(
      'mcp.builtin-cua-driver-extra.tool',
    );
  });
});

describe('stale mount cleanup', () => {
  it('drops the legacy Computer Use mount and keeps the rest in order', () => {
    expect(
      stripLegacyCuaMounts([LEGACY_CUA_SERVER_ID, 'builtin-serena', 'custom']),
    ).toEqual(['builtin-serena', 'custom']);
  });

  it('keeps a session that never carried the stale id unchanged', () => {
    const ids = ['builtin-serena', CUA_SERVER_ID];
    expect(stripLegacyCuaMounts(ids)).toEqual(ids);
  });

  it('does not mutate the caller array', () => {
    const ids = [LEGACY_CUA_SERVER_ID, 'custom'];
    stripLegacyCuaMounts(ids);
    expect(ids).toEqual([LEGACY_CUA_SERVER_ID, 'custom']);
  });
});

describe('live connection config', () => {
  it('labels the server for the UI under the new name', () => {
    setRuntimeCuaConnection({
      generation: 'g1',
      command: process.execPath,
      args: [],
      environment: [],
    });
    const config = getRuntimeCuaConfig();
    expect(config?.id).toBe(CUA_SERVER_ID);
    expect(config?.name).toBe('Synax Computer Use');
  });

  it('reports no config once the connection is cleared', () => {
    setRuntimeCuaConnection(null);
    expect(getRuntimeCuaConfig()).toBeNull();
  });
});
