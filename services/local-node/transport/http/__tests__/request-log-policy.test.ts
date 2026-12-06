import { describe, expect, it } from 'vitest';
import { requestLogLevel, SLOW_REQUEST_MS } from '../request-log-policy.js';

describe('request log level', () => {
  it('keeps fast successful requests at debug so polling does not dominate the log', () => {
    expect(requestLogLevel(200, 5)).toBe('debug');
    expect(requestLogLevel(204, SLOW_REQUEST_MS - 1)).toBe('debug');
  });

  it('keeps slow successes at info', () => {
    expect(requestLogLevel(200, SLOW_REQUEST_MS)).toBe('info');
  });

  it('keeps client errors at info and server errors at warn', () => {
    expect(requestLogLevel(404, 3)).toBe('info');
    expect(requestLogLevel(400, 30)).toBe('info');
    expect(requestLogLevel(500, 3)).toBe('warn');
    expect(requestLogLevel(503, 2000)).toBe('warn');
  });
});
