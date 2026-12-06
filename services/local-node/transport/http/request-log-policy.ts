import type { ApiLogLevel } from '../../infrastructure/runtime/log-store.js';


export const SLOW_REQUEST_MS = 1000;





export function requestLogLevel(status: number, ms: number): ApiLogLevel {
  if (status >= 500) return 'warn';
  if (status >= 400) return 'info';
  if (ms >= SLOW_REQUEST_MS) return 'info';
  return 'debug';
}
