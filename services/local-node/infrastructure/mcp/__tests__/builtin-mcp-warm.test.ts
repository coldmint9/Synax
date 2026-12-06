import { spawn } from 'node:child_process';
import { EventEmitter, once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  builtinWarmState,
  resetBuiltinWarmupForTest,
  startBuiltinWarmup,
  stopBuiltinWarmup,
  recycleBuiltinWarmup,
} from '../builtin-mcp-warm.js';

function fakeProcess() {
  const emitter = new EventEmitter() as EventEmitter & {
    pid: number;
    stderr: EventEmitter;
  };
  emitter.pid = 4242;
  emitter.stderr = new EventEmitter();
  return {
    child: emitter as unknown as ReturnType<typeof spawn>,
    closed: Promise.resolve(),
    stop: vi.fn(async () => {}),
  };
}

describe('resident serena endpoint', () => {
  beforeEach(async () => {
    vi.stubEnv('NODE_ENV', 'development');
    vi.stubEnv('SYNAX_MCP_WARM', '1');
    vi.stubEnv('SYNAX_UVX', '/opt/uv/uvx');
    await resetBuiltinWarmupForTest();
  });

  afterEach(async () => {
    await resetBuiltinWarmupForTest();
    vi.unstubAllEnvs();
  });

  it('starts one server on a loopback port and reports it ready', async () => {
    const running = fakeProcess();
    const launch = vi.fn((_command: string, _args: string[], _options: unknown) => running);
    const probe = vi.fn(async () => true);

    const state = await startBuiltinWarmup({
      launch,
      deps: {
        probe,
        allocatePort: async () => 41001,
      },
    });

    expect(state.status).toBe('ready');
    expect(state.endpoint?.url).toBe('http://127.0.0.1:41001/mcp');
    expect(state.endpoint?.pid).toBe(4242);
    const [, args, options] = launch.mock.calls[0]!;
    expect(args).toContain('--transport');
    expect(args).toContain('streamable-http');
    expect(args).not.toContain('--project');
    expect(options).toMatchObject({ inheritEnv: false });
  });

  it('joins an in-flight start and keeps reusing the ready instance', async () => {
    const launch = vi.fn(() => fakeProcess());
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const probe = vi.fn(async () => {
      await gate;
      return true;
    });

    const first = startBuiltinWarmup({
      launch,
      deps: { probe, allocatePort: async () => 41002 },
    });
    const second = startBuiltinWarmup({
      launch,
      deps: { probe, allocatePort: async () => 41003 },
    });
    expect(second).toBe(first);
    release();
    const settled = await first;

    expect(settled.status).toBe('ready');
    expect(await startBuiltinWarmup({ launch })).toBe(settled);
    expect(launch).toHaveBeenCalledTimes(1);
  });

  it('drops the endpoint when the resident server exits later', async () => {
    const running = fakeProcess();
    const state = await startBuiltinWarmup({
      launch: () => running,
      deps: { probe: async () => true, allocatePort: async () => 41004 },
    });
    expect(state.status).toBe('ready');

    running.child.emit('exit', 1);

    expect(running.stop).toHaveBeenCalledOnce();
    expect(builtinWarmState().status).toBe('failed');
  });

  it('fails without uv instead of starting nothing silently', async () => {
    const state = await startBuiltinWarmup({
      launch: vi.fn(),
      uvRuntime: null,
    });

    expect(state.status).toBe('failed');
    expect(state.error).toContain('uv');
  });

  it('stops the resident server on demand', async () => {
    const running = fakeProcess();
    await startBuiltinWarmup({
      launch: () => running,
      deps: { probe: async () => true, allocatePort: async () => 41005 },
    });

    await stopBuiltinWarmup();

    expect(running.stop).toHaveBeenCalledOnce();
    expect(builtinWarmState().status).toBe('idle');
  });

  it('reaps an unresponsive instance before starting its replacement', async () => {
    const previous = fakeProcess();
    const stopped = Promise.withResolvers<void>();
    previous.stop.mockReturnValue(stopped.promise);
    const first = await startBuiltinWarmup({
      launch: () => previous,
      deps: { allocatePort: async () => 41006, probe: async () => true },
    });
    const recycling = recycleBuiltinWarmup(first.endpoint!);
    const launch = vi.fn(() => fakeProcess());
    const second = startBuiltinWarmup({
      launch,
      deps: { probe: async () => true, allocatePort: async () => 41007 },
    });
    try {
      expect(previous.stop).toHaveBeenCalledOnce();
      expect(launch).not.toHaveBeenCalled();
    } finally {
      stopped.resolve();
    }
    await recycling;
    expect((await second).endpoint?.port).toBe(41007);
    previous.child.emit('exit', 0);
    expect(builtinWarmState().endpoint?.port).toBe(41007);
  });

  it('blocks a pending launch and later warm-up requests after shutdown starts', async () => {
    const allocated = Promise.withResolvers<number>();
    const allocating = Promise.withResolvers<void>();
    const launch = vi.fn(() => fakeProcess());
    const first = startBuiltinWarmup({
      launch,
      deps: { allocatePort: () => { allocating.resolve(); return allocated.promise; } },
    });
    await allocating.promise;
    await stopBuiltinWarmup();
    allocated.resolve(41008);

    expect((await first).status).toBe('idle');
    expect((await startBuiltinWarmup({ launch })).status).toBe('idle');
    expect(launch).not.toHaveBeenCalled();
  });

  it.skipIf(process.platform === 'win32').each(['SIGTERM', 'SIGKILL'] as const)(
    'reaps the warm launcher and its detached, TERM-resistant descendant after host %s',
    async (signal) => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'synax-serena-warm-'));
      const script = path.join(dir, 'host.mts');
      const target = path.join(dir, 'warm-server.cjs');
      const pidFile = path.join(dir, 'descendant.pid');
      fs.writeFileSync(target, `
        const descendant = ${JSON.stringify(`
          process.on('SIGTERM', () => {});
          require('node:fs').writeFileSync(${JSON.stringify(pidFile)}, String(process.pid));
          setInterval(() => {}, 1000);
        `)};
        require('node:child_process').spawn(process.execPath, ['-e', descendant], {
          detached: true, stdio: 'ignore',
        });
        setInterval(() => {}, 1000);
      `);
      const warmModule = new URL('../builtin-mcp-warm.ts', import.meta.url).href;
      const managedModule = new URL('../../../modules/agent-runtime/managed-process.ts', import.meta.url).href;
      fs.writeFileSync(script, `
        import { existsSync } from 'node:fs';
        import { startBuiltinWarmup, stopBuiltinWarmup } from ${JSON.stringify(warmModule)};
        import { spawnManagedProcess } from ${JSON.stringify(managedModule)};
        process.once('SIGTERM', async () => {
          await stopBuiltinWarmup();
          process.exit(0);
        });
        const warm = await startBuiltinWarmup({
          cwd: ${JSON.stringify(dir)},
          uvRuntime: process.execPath,
          launch: (command, _args, options) => spawnManagedProcess(command, [${JSON.stringify(target)}], options),
          deps: {
            allocatePort: async () => 41009,
            probe: async () => existsSync(${JSON.stringify(pidFile)}),
          },
        });
        console.log('WARM_PID=' + warm.endpoint?.pid);
      `);
      const host = spawn(process.execPath, ['--import', 'tsx', script], {
        stdio: ['ignore', 'pipe', 'inherit'],
      });
      const closed = once(host, 'close');
      let output = '';
      host.stdout.on('data', (chunk) => { output += chunk.toString(); });
      let pids: number[] = [];
      try {
        const launcherPid = await vi.waitFor(() => {
          const match = output.match(/^WARM_PID=(\d+)$/m);
          expect(match).not.toBeNull();
          return Number(match?.[1]);
        }, { timeout: 5000 });
        pids = [launcherPid, Number(fs.readFileSync(pidFile, 'utf8'))];
        for (const pid of pids) expect(() => process.kill(pid, 0)).not.toThrow();
        host.kill(signal);
        expect(await closed).toEqual(signal === 'SIGTERM' ? [0, null] : [null, 'SIGKILL']);
        await vi.waitFor(() => {
          for (const pid of pids) expect(() => process.kill(pid, 0)).toThrow();
        }, { timeout: 5000 });
        pids = [];
      } finally {
        if (host.exitCode === null && host.signalCode === null) host.kill('SIGKILL');
        await closed;
        for (const pid of pids) {
          try { process.kill(pid, 'SIGKILL'); } catch {  }
        }
        fs.rmSync(dir, { recursive: true, force: true });
      }
    },
    12_000,
  );
});
