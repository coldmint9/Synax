import { describe, expect, it } from 'vitest';
import { DEFAULT_COMPUTER_USE_SETTINGS, describeComputerUseStrategyMismatch, mergeComputerUseSettings, resolveComputerUseStrategy } from './strategy.js';

const enabledSettings = { ...DEFAULT_COMPUTER_USE_SETTINGS, enabled: true };

describe('computer use strategy', () => {
  it('uses Direct Cua without initializing or configuring Jev', () => {
    expect(resolveComputerUseStrategy(enabledSettings)).toBe('direct');
    expect(resolveComputerUseStrategy({ ...enabledSettings, jev: { enabled: false, fallback: 'fail_closed' } })).toBe('direct');
  });
  it('allows explicit Direct Cua even with Jev configured', () => {
    expect(resolveComputerUseStrategy({ ...enabledSettings, strategy: 'direct', jev: { enabled: true, fallback: 'fail_closed' } })).toBe('direct');
  });
  it('keeps Direct Cua usable when a Jev strategy has no enabled connection', () => {
    const misconfigured = { ...enabledSettings, strategy: 'jev' as const };
    expect(resolveComputerUseStrategy(misconfigured)).toBe('direct');
    expect(describeComputerUseStrategyMismatch(misconfigured)).toMatch(/Jev connection is not enabled/);
  });
  it('reports no mismatch once the Jev connection is enabled', () => {
    const configured = { ...enabledSettings, strategy: 'jev' as const, jev: { enabled: true, fallback: 'fail_closed' as const } };
    expect(resolveComputerUseStrategy(configured)).toBe('jev');
    expect(describeComputerUseStrategyMismatch(configured)).toBeNull();
    expect(describeComputerUseStrategyMismatch(enabledSettings)).toBeNull();
    expect(describeComputerUseStrategyMismatch({ ...enabledSettings, enabled: false, strategy: 'jev' })).toBeNull();
  });
  it('disables the capability when the user turns it off', () => {
    expect(resolveComputerUseStrategy()).toBe('disabled');
    expect(resolveComputerUseStrategy({ ...DEFAULT_COMPUTER_USE_SETTINGS, enabled: false })).toBe('disabled');
  });
  it('requires global opt-in and lets projects further disable access', () => {
    expect(mergeComputerUseSettings(undefined, enabledSettings).enabled).toBe(false);
    expect(mergeComputerUseSettings(DEFAULT_COMPUTER_USE_SETTINGS, enabledSettings).enabled).toBe(false);
    expect(mergeComputerUseSettings(enabledSettings, undefined).enabled).toBe(true);
    expect(mergeComputerUseSettings(enabledSettings, enabledSettings).enabled).toBe(true);
    expect(mergeComputerUseSettings(enabledSettings, DEFAULT_COMPUTER_USE_SETTINGS).enabled).toBe(false);
  });
});
