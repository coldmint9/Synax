import { request } from 'node:http';

export interface RuntimeHealthOptions {
  
  timeoutMs?: number;
}









export function probeRuntimeHealth(
  port: number,
  options: RuntimeHealthOptions = {},
): Promise<boolean> {
  if (!Number.isInteger(port) || port < 1 || port > 65535) return Promise.resolve(false);
  const timeoutMs = options.timeoutMs ?? 10_000;
  return new Promise<boolean>((resolve) => {
    let settled = false;
    const finish = (healthy: boolean) => {
      if (settled) return;
      settled = true;
      resolve(healthy);
    };
    const req = request(
      {
        host: '127.0.0.1',
        port,
        path: '/api/health',
        method: 'GET',
        
        agent: false,
      },
      (res) => {
        res.resume();
        const status = res.statusCode ?? 0;
        finish(status >= 200 && status < 300);
      },
    );
    req.setTimeout(timeoutMs, () => {
      req.destroy();
      finish(false);
    });
    req.on('error', () => finish(false));
    req.end();
  });
}
