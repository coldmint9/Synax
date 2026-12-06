import { describe, expect, it } from 'vitest';
import {
  ALLOW_FOREGROUND_ENV,
  applyDeliveryPolicy,
  describeDeliveryRefusal,
} from './delivery-policy.js';

const DELIVERY_MODE_TOOLS = [
  'click',
  'double_click',
  'type_text',
  'press_key',
  'hotkey',
  'scroll',
  'set_value',
];

describe('background delivery policy', () => {
  it.each(DELIVERY_MODE_TOOLS)('pins %s to background delivery', (tool) => {
    expect(applyDeliveryPolicy(tool, { pid: 42, window_id: 7, delivery_mode: 'foreground' })).toEqual({
      allow: true,
      args: { pid: 42, window_id: 7, delivery_mode: 'background' },
    });
  });

  it('adds background delivery when the caller omits the field', () => {
    expect(applyDeliveryPolicy('click', { pid: 42, element_index: 3 })).toEqual({
      allow: true,
      args: { pid: 42, element_index: 3, delivery_mode: 'background' },
    });
  });

  it.each(['bring_to_front', 'invoke_menu', 'move_cursor', 'drag'])(
    'refuses %s before it reaches the driver',
    (tool) => {
      const decision = applyDeliveryPolicy(tool, { pid: 42, window_id: 7 });
      expect(decision.allow).toBe(false);
      if (decision.allow) return;
      expect(decision.message).toContain(ALLOW_FOREGROUND_ENV);
      expect(decision.message).toContain(tool);
    },
  );

  it('refuses a modified click, which macOS can only deliver by fronting', () => {
    const decision = applyDeliveryPolicy('click', {
      pid: 42,
      window_id: 7,
      modifiers: ['cmd'],
    });
    expect(decision.allow).toBe(false);
    if (decision.allow) return;
    expect(decision.message).toContain('modifiers');
  });

  it.each(['type_text', 'press_key', 'hotkey'])(
    'refuses %s without an explicit target instead of typing into the frontmost app',
    (tool) => {
      const decision = applyDeliveryPolicy(tool, { text: 'hello', keys: ['cmd', 'c'] });
      expect(decision.allow).toBe(false);
      if (decision.allow) return;
      expect(decision.message).toContain('frontmost');
    },
  );

  it('keeps observation and process tools untouched', () => {
    for (const tool of ['get_window_state', 'list_windows', 'get_desktop_state', 'kill_app', 'launch_app']) {
      const args = { pid: 42, window_id: 7 };
      expect(applyDeliveryPolicy(tool, args)).toEqual({ allow: true, args });
    }
  });

  it('lets the opt-out switch restore foreground delivery and fronting tools', () => {
    const options = { allowForeground: true };
    expect(applyDeliveryPolicy('bring_to_front', { pid: 42 }, options)).toEqual({
      allow: true,
      args: { pid: 42 },
    });
    expect(applyDeliveryPolicy('click', { pid: 42, delivery_mode: 'foreground' }, options)).toEqual({
      allow: true,
      args: { pid: 42, delivery_mode: 'foreground' },
    });
  });
});

describe('delivery refusal note', () => {
  it.each(['background_unavailable', 'foreground_unavailable'])(
    'explains a %s refusal without escalating it',
    (code) => {
      const note = describeDeliveryRefusal({ isError: true, structuredContent: { code } });
      expect(note).toContain(code);
      expect(note).toContain('Do not retry in the foreground');
    },
  );

  it('ignores successful results and unrelated errors', () => {
    expect(describeDeliveryRefusal({ content: [] })).toBeNull();
    expect(describeDeliveryRefusal({ structuredContent: { code: 'invalid_arguments' } })).toBeNull();
    expect(describeDeliveryRefusal({ structuredContent: { code: '' } })).toBeNull();
    expect(describeDeliveryRefusal(null)).toBeNull();
    expect(describeDeliveryRefusal('background_unavailable')).toBeNull();
  });
});
