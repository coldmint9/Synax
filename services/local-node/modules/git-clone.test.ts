import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cloneRepository, GitCloneError, parseCloneRemote, sshCloneUrl } from './git-clone.js';

type CloneRunner = NonNullable<Parameters<typeof cloneRepository>[0]['run']>;
type CloneCall = [string, string[], { env: Record<string, string> }];

const roots: string[] = [];
function destination() {
  const root = mkdtempSync(path.join(tmpdir(), 'synax-clone-'));
  roots.push(root);
  return path.join(root, 'repo');
}

function rejectWith(stderr: string) {
  return Object.assign(new Error('exit 128'), { stderr });
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe('git clone', () => {
  it('accepts the remote forms recorded stores and rejects option smuggling', () => {
    expect(parseCloneRemote('https://git.example.test/a/b.git')).toMatchObject({ host: 'git.example.test', https: true });
    expect(parseCloneRemote('git@git.example.test:a/b.git')).toMatchObject({ host: 'git.example.test', https: false });
    expect(parseCloneRemote('ssh://git@git.example.test/a/b.git')).toMatchObject({ host: 'git.example.test' });
    expect(() => parseCloneRemote('--upload-pack=evil')).toThrow(GitCloneError);
    expect(() => parseCloneRemote('file:///etc/passwd')).toThrow(GitCloneError);
  });

  it('clones an https registration over this machine SSH setup', async () => {
    const run = vi.fn(async () => ({ stdout: '', stderr: '' }));
    const hostToken = vi.fn(() => 'secret-token');
    await cloneRepository({
      repoUrl: 'https://git.example.test/group/repo.git',
      destination: destination(),
      hostToken,
      run: run as unknown as CloneRunner,
    });

    const [command, args, options] = run.mock.calls[0] as unknown as CloneCall;
    expect(command).toBe('git');
    
    expect(args).toEqual(['clone', 'git@git.example.test:group/repo.git', expect.any(String)]);
    expect(options.env.GIT_TERMINAL_PROMPT).toBe('0');
    expect(options.env.GIT_SSH_COMMAND).toContain('BatchMode=yes');
    
    expect(hostToken).not.toHaveBeenCalled();
    expect(options.env.GIT_CONFIG_COUNT).toBe(process.env.GIT_CONFIG_COUNT);
  });

  it('keeps an SSH address and its own port unchanged', () => {
    expect(sshCloneUrl(parseCloneRemote('git@git.example.test:group/repo.git'))).toBe('git@git.example.test:group/repo.git');
    expect(sshCloneUrl(parseCloneRemote('ssh://git@git.example.test:2222/group/repo.git'))).toBe('ssh://git@git.example.test:2222/group/repo.git');
    expect(sshCloneUrl(parseCloneRemote('https://git.example.test:8443/group/repo.git'))).toBe('ssh://git@git.example.test:8443/group/repo.git');
    expect(sshCloneUrl(parseCloneRemote('https://git.example.test/a/b.git'))).toBe('git@git.example.test:a/b.git');
  });

  it('falls back to the registered GitLab token when SSH is refused', async () => {
    const run = vi.fn()
      .mockRejectedValueOnce(rejectWith('git@git.example.test: Permission denied (publickey).\n'))
      .mockResolvedValueOnce({ stdout: '', stderr: '' });
    await cloneRepository({
      repoUrl: 'https://git.example.test/group/repo.git',
      destination: destination(),
      hostToken: host => host === 'git.example.test' ? 'secret-token' : undefined,
      run: run as unknown as CloneRunner,
    });

    expect(run).toHaveBeenCalledTimes(2);
    const [, sshArgs] = run.mock.calls[0] as unknown as CloneCall;
    const [, httpsArgs, httpsOptions] = run.mock.calls[1] as unknown as CloneCall;
    expect(sshArgs[1]).toBe('git@git.example.test:group/repo.git');
    
    expect(httpsArgs[1]).toBe('https://git.example.test/group/repo.git');
    expect(httpsArgs.join(' ')).not.toContain('secret-token');
    expect(httpsOptions.env.GIT_CONFIG_KEY_0).toBe('http.https://git.example.test/.extraHeader');
    expect(httpsOptions.env.GIT_CONFIG_VALUE_0).toContain(Buffer.from('oauth2:secret-token').toString('base64'));
  });

  it('tells the user what to configure when SSH fails and no token is registered', async () => {
    const rejected = vi.fn(async () => { throw rejectWith('git@git.example.test: Permission denied (publickey).\n'); });
    await expect(cloneRepository({ repoUrl: 'https://git.example.test/a.git', destination: destination(), run: rejected as unknown as CloneRunner }))
      .rejects.toThrow('git.example.test 的 SSH 认证未通过。请在本机配置 git.example.test 的 SSH 密钥（~/.ssh 与 ssh-agent），或在「设置 → GitLab 登录」中配置该主机的访问令牌后重试。');

    const unknownHost = vi.fn(async () => { throw rejectWith('Host key verification failed.\n'); });
    await expect(cloneRepository({ repoUrl: 'https://git.example.test/a.git', destination: destination(), run: unknownHost as unknown as CloneRunner }))
      .rejects.toThrow('尚未确认 git.example.test 的 SSH 指纹（可先执行 ssh -T git@git.example.test）');
  });

  it('reports both attempts when the token fallback is refused as well', async () => {
    const run = vi.fn()
      .mockRejectedValueOnce(rejectWith('git@git.example.test: Permission denied (publickey).\n'))
      .mockRejectedValueOnce(rejectWith('remote: HTTP Basic: Access denied\nfatal: Authentication failed for repository\n'));
    await expect(cloneRepository({
      repoUrl: 'https://git.example.test/a.git',
      destination: destination(),
      hostToken: () => 'expired-token',
      run: run as unknown as CloneRunner,
    })).rejects.toThrow('git.example.test 的 SSH 认证未通过；改用 GitLab 令牌重试仍未通过（git.example.test 拒绝了访问凭据）。请确认令牌权限或本机 SSH 配置。');
  });

  it('removes a half-written directory and explains the failure', async () => {
    const target = destination();
    const run = vi.fn(async () => { throw rejectWith('remote: Repository not found.\nfatal: repository not found\n'); });
    await expect(cloneRepository({ repoUrl: 'https://git.example.test/a.git', destination: target, run: run as unknown as CloneRunner }))
      .rejects.toThrow(/repository not found/);
    expect(existsSync(target)).toBe(false);
  });
});
