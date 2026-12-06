



















export const ALLOW_FOREGROUND_ENV = 'SYNAX_COMPUTER_USE_ALLOW_FOREGROUND';


const DELIVERY_MODE_TOOLS: ReadonlySet<string> = new Set([
  'click',
  'double_click',
  'type_text',
  'press_key',
  'hotkey',
  'scroll',
  'set_value',
]);









const FRONTING_TOOLS: ReadonlySet<string> = new Set(['bring_to_front', 'invoke_menu']);


const POINTER_TOOLS: ReadonlySet<string> = new Set(['move_cursor', 'drag']);


const FRONTMOST_INPUT_TOOLS: ReadonlySet<string> = new Set(['type_text', 'press_key', 'hotkey']);


const REFUSAL_CODES: ReadonlySet<string> = new Set([
  'background_unavailable',
  'foreground_unavailable',
]);

export interface DeliveryPolicyOptions {
  
  allowForeground?: boolean;
}

export type DeliveryDecision =
  | { allow: true; args: Record<string, unknown> }
  | { allow: false; message: string };

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function nonEmptyArray(value: unknown): boolean {
  return Array.isArray(value) && value.length > 0;
}

function refusal(reason: string): DeliveryDecision {
  return {
    allow: false,
    message: `${reason} Background delivery is the only delivery mode of this runtime. Set ${ALLOW_FOREGROUND_ENV}=1 only when the user explicitly accepts that automation takes their focus.`,
  };
}

function frontingMessage(tool: string): string {
  return (
    `\`${tool}\` is refused: it raises or activates a window, which takes the focus of whoever is using this desktop. ` +
    'Observe a fresh semantic window state and act on its elements instead; background AX actions reach backgrounded windows.'
  );
}

function pointerMessage(tool: string): string {
  return (
    `\`${tool}\` is refused: it moves the real hardware pointer, so the user loses their cursor. ` +
    'Use a semantic element action (element_token, or element_index + snapshot_id) instead.'
  );
}

function modifierMessage(tool: string): string {
  return (
    `\`${tool}\` with modifiers is refused: macOS only observes live modifier state when the target is fronted for the kernel event. ` +
    'Use the semantic element action, the `page` tool for browser content, or report the blocker.'
  );
}

function frontmostMessage(tool: string): string {
  return (
    `\`${tool}\` without an explicit pid or target is refused: the driver would type or send keys into whatever application is frontmost, ` +
    'which is the user’s current window. Pass the exact pid (and window_id) of the target, or address a semantic element.'
  );
}

function hasExplicitTarget(args: Record<string, unknown>): boolean {
  if (typeof args.pid === 'number') return true;
  const target = args.target;
  return typeof target === 'object' && target !== null && Object.keys(target).length > 0;
}


export function applyDeliveryPolicy(
  tool: string,
  args: Record<string, unknown>,
  options: DeliveryPolicyOptions = {},
): DeliveryDecision {
  if (options.allowForeground) return { allow: true, args };
  const name = text(tool);
  if (FRONTING_TOOLS.has(name)) return refusal(frontingMessage(name));
  if (POINTER_TOOLS.has(name)) return refusal(pointerMessage(name));
  if (DELIVERY_MODE_TOOLS.has(name)) {
    if ((name === 'click' || name === 'double_click') && nonEmptyArray(args.modifiers))
      return refusal(modifierMessage(name));
    if (FRONTMOST_INPUT_TOOLS.has(name) && !hasExplicitTarget(args))
      return refusal(frontmostMessage(name));
    return { allow: true, args: { ...args, delivery_mode: 'background' } };
  }
  return { allow: true, args };
}









export function describeDeliveryRefusal(result: unknown): string | null {
  if (!result || typeof result !== 'object') return null;
  const structured = (result as { structuredContent?: unknown }).structuredContent;
  if (!structured || typeof structured !== 'object') return null;
  const code = text((structured as Record<string, unknown>).code);
  if (!REFUSAL_CODES.has(code)) return null;
  return [
    `Background delivery was refused by the driver (${code}).`,
    'Do not retry in the foreground: that fronts the window and takes the user’s focus.',
    'Reobserve and address a semantic element (element_token, or element_index + snapshot_id from a fresh get_window_state),',
    'use the `page` tool for browser content, or report the blocker to the user.',
  ].join(' ');
}
