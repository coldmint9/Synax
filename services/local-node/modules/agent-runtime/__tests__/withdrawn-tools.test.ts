import { describe, expect, it } from 'vitest';
import { toolRegistry } from '../tool-registry.js';
import { isToolWithdrawn } from '../withdrawn-tools.js';

describe('withdrawn tools', () => {
  it('has no builtin withdrawal and no longer registers file.patch', () => {
    expect(isToolWithdrawn('file.patch')).toBe(false);
    expect(() => toolRegistry.get('file.patch')).toThrow();
    expect(toolRegistry.list().some((tool) => tool.id === 'file.patch')).toBe(false);
    expect(toolRegistry.list().some((tool) => tool.id === 'file.edit')).toBe(true);
    expect(toolRegistry.list().some((tool) => tool.id === 'file.multi_edit')).toBe(true);
  });
});
