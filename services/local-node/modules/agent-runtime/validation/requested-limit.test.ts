import { describe, expect, it } from 'vitest';
import { requestedLimit } from './requested-limit.js';

describe('requestedLimit', () => {
  it('narrows an oversize request to the published cap instead of failing', () => {
    expect(requestedLimit(3000, 2000, 2000)).toBe(2000);
    expect(requestedLimit(10, 5, 10)).toBe(10);
  });

  it('keeps an in-range request and falls back when nothing was asked', () => {
    expect(requestedLimit(1200, 2000, 2000)).toBe(1200);
    expect(requestedLimit(undefined, 6000, 12000)).toBe(6000);
  });

  it('never returns an empty or fractional budget', () => {
    expect(requestedLimit(0, 50, 200)).toBe(1);
    expect(requestedLimit(12.9, 50, 200)).toBe(12);
    expect(requestedLimit(Number.NaN, 50, 200)).toBe(50);
  });
});
