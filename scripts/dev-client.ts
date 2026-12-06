import { CLIENT_DIR, ensureWorkspaceInstall, logStart, readPort, waitForExit } from './_shared.js';
import { assertDevPortsAvailable, spawnDevServer, stopDevServer } from './dev-server-lifecycle.js';

const port = readPort('WEB_PORT', 5174);
const apiPort = readPort('PORT', 3211);
const host = process.env.WEB_HOST ?? '127.0.0.1';
try {
  await assertDevPortsAvailable([port], host);
  await ensureWorkspaceInstall();
  logStart('dev:client', `http://${host}:${port} -> API http://127.0.0.1:${apiPort}`);
  const proc = spawnDevServer('node_modules/vite/bin/vite.js', [
    '--force', '--host', host, '--port', String(port), '--strictPort',
  ], CLIENT_DIR, { ...process.env, PORT: String(apiPort), WEB_PORT: String(port) });
  const stop = () => stopDevServer(proc);
  process.once('SIGINT', () => { stop(); process.exitCode = 130; });
  process.once('SIGTERM', () => { stop(); process.exitCode = 143; });
  process.once('exit', stop);
  const code = await waitForExit(proc);
  if (process.exitCode === undefined) process.exitCode = code;
} catch (error) {
  console.error('[dev:client]', error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
