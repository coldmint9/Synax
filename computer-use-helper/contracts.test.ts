import { describe, expect, it } from 'vitest';
import * as helper from './contracts.js';
import * as electronMirror from '../electron/lib/cua-helper-contracts.js';





describe('helper contract mirror', () => {
  it('keeps the Electron mirror in sync with the canonical helper contract', () => {
    expect(electronMirror.COMPUTER_USE_HELPER_BUNDLE_ID).toBe(
      helper.COMPUTER_USE_HELPER_BUNDLE_ID,
    );
    expect(electronMirror.COMPUTER_USE_HELPER_MACOS_APP_NAME).toBe(
      helper.COMPUTER_USE_HELPER_MACOS_APP_NAME,
    );
    expect(electronMirror.COMPUTER_USE_HELPER_RESOURCE_DIR).toBe(
      helper.COMPUTER_USE_HELPER_RESOURCE_DIR,
    );
    expect(electronMirror.COMPUTER_USE_ENV_PREFIX).toBe(helper.COMPUTER_USE_ENV_PREFIX);
    expect(electronMirror.COMPUTER_USE_LEGACY_ENV_PREFIX).toBe(
      helper.COMPUTER_USE_LEGACY_ENV_PREFIX,
    );
    expect(electronMirror.COMPUTER_USE_EXIT_CODES).toEqual(helper.COMPUTER_USE_EXIT_CODES);
    expect(electronMirror.CUA_SDK_VERSION).toBe(helper.CUA_SDK_VERSION);
    expect(electronMirror.CUA_GENERATION_FLAG).toBe(helper.CUA_GENERATION_FLAG);
    expect(electronMirror.CUA_VERSION_FLAG).toBe(helper.CUA_VERSION_FLAG);
  });

  it('keeps the deprecated aliases in sync during the migration window', () => {
    expect(electronMirror.CUA_HELPER_BUNDLE_ID).toBe(helper.CUA_HELPER_BUNDLE_ID);
    expect(electronMirror.CUA_HELPER_MACOS_APP_NAME).toBe(helper.CUA_HELPER_MACOS_APP_NAME);
    expect(electronMirror.CUA_HELPER_RESOURCE_DIR).toBe(helper.CUA_HELPER_RESOURCE_DIR);
    expect(electronMirror.CUA_EXIT_CODES).toEqual(helper.CUA_EXIT_CODES);
    expect(electronMirror.cuaHelperExecutableName('darwin')).toBe(
      helper.cuaHelperExecutableName('darwin'),
    );
  });
});

describe('Computer Use identity', () => {
  it('names the helper per platform', () => {
    expect(helper.computerUseHelperExecutableName('darwin')).toBe('synax-computer-use');
    expect(helper.computerUseHelperExecutableName('linux')).toBe('synax-computer-use');
    expect(helper.computerUseHelperExecutableName('win32')).toBe('synax-computer-use.exe');
  });

  it('owns an independent macOS bundle id', () => {
    expect(helper.COMPUTER_USE_HELPER_BUNDLE_ID).toBe('com.synax.computer-use');
    
    
    expect(helper.COMPUTER_USE_HELPER_BUNDLE_ID).not.toBe('com.synax.desktop');
    expect(helper.COMPUTER_USE_HELPER_BUNDLE_ID).not.toBe('com.Synax.desktop');
  });

  it('uses a prefixed environment namespace with a legacy fallback', () => {
    expect(helper.COMPUTER_USE_ENV_PREFIX).toBe('SYNAX_COMPUTER_USE_');
    expect(helper.COMPUTER_USE_LEGACY_ENV_PREFIX).toBe('SYNAX_CUA_');
  });
});

describe('deprecated aliases', () => {
  it('forward to the renamed constants now that the artifact moved', () => {
    
    
    expect(helper.CUA_HELPER_RESOURCE_DIR).toBe(helper.COMPUTER_USE_HELPER_RESOURCE_DIR);
    expect(helper.CUA_HELPER_BUNDLE_ID).toBe(helper.COMPUTER_USE_HELPER_BUNDLE_ID);
    expect(helper.CUA_HELPER_MACOS_APP_NAME).toBe(helper.COMPUTER_USE_HELPER_MACOS_APP_NAME);
    expect(helper.cuaHelperExecutableName('win32')).toBe('synax-computer-use.exe');
    expect(helper.CUA_EXIT_CODES).toEqual(helper.COMPUTER_USE_EXIT_CODES);
  });
});

describe('Computer Use environment variables', () => {
  it('prefers the current prefix and falls back to the legacy one', () => {
    expect(helper.readComputerUseEnv('driverPath', { SYNAX_COMPUTER_USE_DRIVER_PATH: '/new' })).toBe(
      '/new',
    );
    expect(helper.readComputerUseEnv('driverPath', { SYNAX_CUA_DRIVER_PATH: '/old' })).toBe('/old');
    expect(
      helper.readComputerUseEnv('driverPath', {
        SYNAX_COMPUTER_USE_DRIVER_PATH: '/new',
        SYNAX_CUA_DRIVER_PATH: '/old',
      }),
    ).toBe('/new');
  });

  it('treats an empty current value as unset', () => {
    expect(
      helper.readComputerUseEnv('helperRoot', {
        SYNAX_COMPUTER_USE_HELPER_ROOT: '',
        SYNAX_CUA_HELPER_ROOT: '/old',
      }),
    ).toBe('/old');
  });

  it('returns undefined when neither spelling is set', () => {
    expect(helper.readComputerUseEnv('bundleId', {})).toBeUndefined();
  });

  it('keeps the env key map and reader identical in the Electron mirror', () => {
    expect(electronMirror.COMPUTER_USE_ENV_KEYS).toEqual(helper.COMPUTER_USE_ENV_KEYS);
    expect(electronMirror.readComputerUseEnv('helperPath', { SYNAX_CUA_HELPER_PATH: '/h' })).toBe(
      '/h',
    );
  });
});
