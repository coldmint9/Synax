import { describe, expect, it } from 'vitest';
import { buildLoopSystemPrompt } from '../loop-prompt.js';
import { synaxAgentProfile } from '../synax/synax-agent-profile.js';

const base = {
  profile: synaxAgentProfile,
  context: null,
  loopHintsOverride: [],
};

describe('session control plane prompt section', () => {
  it('teaches the plane when an actuator is exposed', () => {
    for (const availableToolIds of [['session.send'], ['session.control']]) {
      const prompt = buildLoopSystemPrompt({ ...base, availableToolIds });
      expect(prompt).toContain('## Session control plane');
      expect(prompt).toContain('TARGET_STOPPED');
      expect(prompt).toContain('session.wait');
      expect(prompt).toContain('supervised children');
    }
  });

  it('stays silent for reads alone or without the plane', () => {
    for (const availableToolIds of [[], ['session.tail', 'session.list', 'session.status']]) {
      const prompt = buildLoopSystemPrompt({ ...base, availableToolIds });
      expect(prompt).not.toContain('## Session control plane');
    }
  });
});
