import { describe, expect, it } from 'vitest';
import { buildLanguageDirective } from '../language-directive.js';

describe('buildLanguageDirective', () => {
  it('names the configured language', () => {
    expect(buildLanguageDirective('zh')).toContain('written in Chinese (Simplified)');
    expect(buildLanguageDirective('en')).toContain('written in English');
  });

  it('keeps the tool call title on the directive side', () => {
    
    
    
    expect(buildLanguageDirective('zh')).toContain('`actionTitle`');
    expect(buildLanguageDirective('zh')).toContain('follows this directive');
  });
});
