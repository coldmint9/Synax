












export const CONTRIBUTION_QUERY_HISTORY_MESSAGES = 2;
export const CONTRIBUTION_QUERY_HISTORY_CHARS = 400;

interface QueryMessage {
  role: string;
  content?: string;
  metadata?: Record<string, unknown>;
}







export function buildContributionQuery(
  prompt: string,
  messages: readonly QueryMessage[],
  options: { maxMessages?: number; maxChars?: number } = {},
): string {
  const maxMessages = options.maxMessages ?? CONTRIBUTION_QUERY_HISTORY_MESSAGES;
  const maxChars = options.maxChars ?? CONTRIBUTION_QUERY_HISTORY_CHARS;
  const current = prompt.trim();
  const previous: string[] = [];
  for (let index = messages.length - 1; index >= 0 && previous.length < maxMessages; index -= 1) {
    const message = messages[index];
    if (message.role !== 'user') continue;
    if ((message.metadata ?? {}).source === 'system_injection') continue;
    const text = String(message.content ?? '').trim();
    if (!text || text === current) continue;
    previous.push(text.slice(-maxChars));
  }
  return [current, ...previous].filter(Boolean).join('\n');
}
