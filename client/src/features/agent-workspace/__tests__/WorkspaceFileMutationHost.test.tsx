import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { agentRuntimeApi } from '../../../adapters/transport/agentRuntime';
import { projectApi } from '../../../adapters/transport/project';
import { WorkspaceFileMutationHost } from '../WorkspaceFileMutationHost';
import { requestFileMutation } from '../fileContextMutations';
import { useSessionWorkspaceStore, workspaceLayoutOf } from '../state/sessionWorkspaceStore';
import { useAgentSessionStore } from '../state/agentSessionStore';

vi.mock('../../../adapters/transport/project', () => ({ projectApi: {
  renameWorkspaceFile: vi.fn(), trashWorkspaceFile: vi.fn(),
} }));

function start() { render(<MemoryRouter><WorkspaceFileMutationHost /></MemoryRouter>); }
const tabs = [{ id: 'file@api:src/a.ts', kind: 'file' as const, title: 'API / a.ts', path: 'src/a.ts', rootId: 'api' }];

function layout() {
  return workspaceLayoutOf(useSessionWorkspaceStore.getState());
}

beforeEach(() => {
  useAgentSessionStore.setState({ sessions: [{ id: 'session-1', status: 'completed' }] as ReturnType<typeof useAgentSessionStore.getState>['sessions'] });
  useSessionWorkspaceStore.setState({
    layouts: {
      [useSessionWorkspaceStore.getState().activeWorkspaceId]: {
        tabs,
        activeTabId: tabs[0].id,
        presentation: 'dock',
      },
    },
    sessions: {},
  });
});
afterEach(() => { vi.restoreAllMocks(); });

describe('workspace file mutation confirmation', () => {
  it('renames a file and retargets its open tab only after API success', async () => {
    const rename = vi.spyOn(agentRuntimeApi, 'renameSessionEnvironmentFile').mockResolvedValue({
      sessionId: 'session-1', previousPath: 'src/a.ts', path: 'src/new.ts',
    });
    start();
    act(() => requestFileMutation({ sessionId: 'session-1', rootId: 'api', path: 'src/a.ts', kind: 'rename' }));
    const name = await screen.findByLabelText('新文件名');
    fireEvent.change(name, { target: { value: 'new.ts' } });
    expect(layout().tabs[0].path).toBe('src/a.ts');
    fireEvent.click(screen.getByRole('button', { name: '重命名文件' }));
    await waitFor(() => expect(rename).toHaveBeenCalledWith('session-1', { path: 'src/a.ts', newName: 'new.ts', rootId: 'api' }));
    await waitFor(() => expect(layout().tabs[0].path).toBe('src/new.ts'));
  });
  it('requires confirmation before trash and preserves tabs when cancelled', async () => {
    const trash = vi.spyOn(agentRuntimeApi, 'trashSessionEnvironmentFile').mockResolvedValue({ sessionId: 'session-1', path: 'src/a.ts', trashed: true });
    start();
    act(() => requestFileMutation({ sessionId: 'session-1', rootId: 'api', path: 'src/a.ts', kind: 'trash' }));
    expect(await screen.findByText(/移到系统废纸篓/)).toBeTruthy();
    expect(trash).not.toHaveBeenCalled();
    await userEvent.setup().click(screen.getByRole('button', { name: '取消' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(layout().tabs).toHaveLength(1);
    act(() => requestFileMutation({ sessionId: 'session-1', rootId: 'api', path: 'src/a.ts', kind: 'trash' }));
    fireEvent.click(await screen.findByRole('button', { name: '移到废纸篓' }));
    await waitFor(() => expect(trash).toHaveBeenCalledWith('session-1', { path: 'src/a.ts', rootId: 'api' }));
    await waitFor(() => expect(layout().tabs).toHaveLength(0));
  });
});

describe('project-scoped file mutation', () => {
  it('renames a project file without a selected session', async () => {
    const rename = vi.mocked(projectApi.renameWorkspaceFile).mockResolvedValue({
      projectId: 'p', previousPath: 'src/a.ts', path: 'src/new.ts',
    });
    start();
    act(() => requestFileMutation({ projectId: 'p', rootId: 'api', path: 'src/a.ts', kind: 'rename' }));
    const name = await screen.findByLabelText('新文件名');
    fireEvent.change(name, { target: { value: 'new.ts' } });
    fireEvent.click(screen.getByRole('button', { name: '重命名文件' }));
    await waitFor(() => expect(rename).toHaveBeenCalledWith('p', { path: 'src/a.ts', newName: 'new.ts', rootId: 'api' }));
    await waitFor(() => expect(layout().tabs[0].path).toBe('src/new.ts'));
  });

  it('trashes a project file only after confirmation', async () => {
    const trash = vi.mocked(projectApi.trashWorkspaceFile).mockResolvedValue({
      projectId: 'p', path: 'src/a.ts', trashed: true,
    });
    start();
    act(() => requestFileMutation({ projectId: 'p', rootId: 'api', path: 'src/a.ts', kind: 'trash' }));
    expect(await screen.findByText(/移到系统废纸篓/)).toBeTruthy();
    expect(trash).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '移到废纸篓' }));
    await waitFor(() => expect(trash).toHaveBeenCalledWith('p', { path: 'src/a.ts', rootId: 'api' }));
    await waitFor(() => expect(layout().tabs).toHaveLength(0));
  });
});
