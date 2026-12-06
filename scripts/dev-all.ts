import { CLIENT_DIR, ROOT_DIR, ensureWorkspaceInstall, logStart, waitForExit } from './_shared.js';
import { assertDevPortsAvailable, resolveWebDevPorts, spawnDevServer, stopDevServer, waitForDevApi } from './dev-server-lifecycle.js';
import type { ChildProcess } from 'node:child_process';

const webHost = process.env.WEB_HOST ?? '127.0.0.1';
const children: ChildProcess[] = [];
const lifetime = new AbortController();
let stopping = false;
function stop() {
  if (stopping) return;
  stopping = true;
  lifetime.abort();
  for (const child of children) stopDevServer(child);
}
const interrupt = () => { stop(); process.exitCode = 130; };
const terminate = () => { stop(); process.exitCode = 143; };
process.once('SIGINT', interrupt);
process.once('SIGTERM', terminate);
process.once('exit', stop);

try {
  const ports = await resolveWebDevPorts();
  const apiPort = Number(ports.PORT);
  const webPort = Number(ports.WEB_PORT);
  const env = { ...process.env, ...ports, WEB_HOST: webHost };
  await assertDevPortsAvailable([apiPort, webPort], webHost);
  await ensureWorkspaceInstall();
  if (lifetime.signal.aborted) throw lifetime.signal.reason;
  logStart('dev:all', `API http://127.0.0.1:${apiPort}`);
  const watch = ['1', 'true'].includes(process.env.SYNAX_API_WATCH ?? '');
  const api = spawnDevServer('node_modules/tsx/dist/cli.mjs', [
    ...(watch ? ['--watch'] : []), 'services/local-node/entrypoints/http-server.ts',
  ], ROOT_DIR, env);
  children.push(api);
  const apiExit = waitForExit(api).then(code => { stop(); return code || 1; });
  await waitForDevApi(apiPort, lifetime.signal);
  
  await assertDevPortsAvailable([webPort], webHost);
  logStart('dev:all', `Web http://${webHost}:${webPort} -> API http://127.0.0.1:${apiPort}`);
  const client = spawnDevServer('node_modules/vite/bin/vite.js', [
    '--force', '--host', webHost, '--port', String(webPort), '--strictPort',
  ], CLIENT_DIR, env);
  children.push(client);
  const code = await Promise.race([apiExit, waitForExit(client)]);
  if (process.exitCode === undefined) process.exitCode = code;
} catch (error) {
  if (!stopping) console.error('[dev:all]', error instanceof Error ? error.message : error);
  if (process.exitCode === undefined) process.exitCode = 1;
} finally {
  stop();
}
