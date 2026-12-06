import { readFileSync } from 'node:fs';

export function loopbackOrigin(value) {
  return /^http:\/\/127\.0\.0\.1:\d+$/.test(value ?? '') ? value : undefined;
}

export function readTokenFile(file) {
  try {
    const token = readFileSync(file, 'utf8').trim();
    return token || undefined;
  } catch {
    return undefined;
  }
}

export async function requestHost(origin, token, pathname, request, timeoutMs) {
  if (!loopbackOrigin(origin) || !token || !pathname.startsWith('/api/')) throw new Error('宿主地址或凭据不可用。');
  const hasBody = request.body !== undefined;
  const timeout = AbortSignal.timeout(timeoutMs);
  return fetch(origin + pathname, {
    method: request.method,
    redirect: 'error',
    headers: {
      Authorization: `Bearer ${token}`,
      ...(request.sessionId ? { 'X-Synax-MCP-Session': request.sessionId } : {}),
      ...(hasBody ? { 'Content-Type': 'application/json' } : {}),
    },
    ...(hasBody ? { body: JSON.stringify(request.body) } : {}),
    signal: request.signal ? AbortSignal.any([request.signal, timeout]) : timeout,
  });
}
