import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SessionHistoryProvider } from '../SessionHistoryContext';
import { UserMessageBlock } from '../UserMessageBlock';
import { conversationHistoryApi } from '../../../adapters/transport/conversationHistory';
import { useShellStore } from '../../../shared/state/shellStore';
import { useAgentSessionStore } from '../state/agentSessionStore';
import type { AgentSession } from '../../../adapters/transport/agentRuntime';
const { navigate } = vi.hoisted(() => ({ navigate: vi.fn() }));
vi.mock('react-router-dom', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useNavigate: () => navigate,
}));
vi.mock('../useConversationHistoryVisit', () => ({ useConversationHistoryVisit: vi.fn() }));
vi.mock('../../../adapters/transport/runtimeEventBus', () => ({ subscribe: () => () => {} }));
vi.mock('../../../adapters/transport/conversationHistory', () => ({
  conversationHistoryApi: { list: vi.fn(), preview: vi.fn(), apply: vi.fn(), edit: vi.fn() },
}));
const session = {
  id: 's',
  status: 'completed',
  sessionMetadata: { backend: { id: 'native' } },
} as unknown as AgentSession;
async function renderMessage() {
  render(
    <SessionHistoryProvider session={session} messages={[]}>
      <UserMessageBlock messageId="msg" content="Original" />
    </SessionHistoryProvider>,
  );
  
  await act(async () => {});
  fireEvent.click(screen.getByRole('button', { name: '编辑消息' }));
  return screen.getByRole('textbox', { name: '编辑已发送消息' });
}
beforeEach(() => {
  vi.clearAllMocks();
  useShellStore.setState((state) => ({ preferences: { ...state.preferences, locale: 'zh' } }));
  vi.mocked(conversationHistoryApi.list).mockResolvedValue({
    sessionId: 's',
    revision: 0,
    reason: null,
    checkpoints: [],
  } as never);
  vi.mocked(conversationHistoryApi.edit).mockResolvedValue({ sessionId: 's', revision: 1 } as never);
  vi.spyOn(useAgentSessionStore.getState(), 'cancelSessionRun').mockResolvedValue();
  vi.spyOn(useAgentSessionStore.getState(), 'resetConversationHistory').mockImplementation(() => {});
  vi.spyOn(useAgentSessionStore.getState(), 'refreshSessions').mockResolvedValue();
  vi.spyOn(useAgentSessionStore.getState(), 'refreshDetail').mockResolvedValue();
});
describe('inline message editing keys', () => {
  it('sends on Enter and leaves Shift+Enter for a line break', async () => {
    const textarea = await renderMessage();
    fireEvent.change(textarea, { target: { value: 'Updated' } });
    fireEvent.keyDown(textarea, { key: 'Enter', shiftKey: true });
    expect(conversationHistoryApi.edit).not.toHaveBeenCalled();
    expect(screen.getByRole('textbox', { name: '编辑已发送消息' })).toBeInTheDocument();
    fireEvent.keyDown(textarea, { key: 'Enter' });
    await waitFor(() =>
      expect(conversationHistoryApi.edit).toHaveBeenCalledWith(
        's',
        expect.objectContaining({ messageId: 'msg', message: 'Updated' }),
      ),
    );
  });
  it('ignores the IME commit Enter and sends only on the next Enter', async () => {
    const textarea = await renderMessage();
    fireEvent.change(textarea, { target: { value: '更新内容' } });
    fireEvent.compositionStart(textarea);
    fireEvent.keyDown(textarea, { key: 'Enter', keyCode: 229 });
    fireEvent.compositionEnd(textarea);
    fireEvent.keyDown(textarea, { key: 'Enter' });
    expect(conversationHistoryApi.edit).not.toHaveBeenCalled();
    expect(screen.getByRole('textbox', { name: '编辑已发送消息' })).toHaveValue('更新内容');
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 40));
    });
    fireEvent.keyDown(textarea, { key: 'Enter' });
    await waitFor(() =>
      expect(conversationHistoryApi.edit).toHaveBeenCalledWith(
        's',
        expect.objectContaining({ messageId: 'msg', message: '更新内容' }),
      ),
    );
  });
  it('keeps Escape as a cancel that never resends', async () => {
    const textarea = await renderMessage();
    fireEvent.change(textarea, { target: { value: 'Updated' } });
    fireEvent.keyDown(textarea, { key: 'Escape' });
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    expect(conversationHistoryApi.edit).not.toHaveBeenCalled();
  });
});
