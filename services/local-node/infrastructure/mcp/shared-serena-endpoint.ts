import { CancelledNotificationSchema, JSONRPCRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { HOST_ORIGIN_ENV, normalizeHostOrigin, readPublishedHostOrigin } from '../runtime/host-origin.js';

export const SHARED_SERENA_PATH = '/internal/serena/mcp';
export const SHARED_SERENA_TOKEN_ENV = 'SYNAX_RUNTIME_SERENA_TOKEN';
export const SHARED_SERENA_WORKSPACE_HEADER = 'x-synax-serena-workspace';

export function sharedSerenaTransport(workspace?: string): StreamableHTTPClientTransport {
  const origin = normalizeHostOrigin(process.env[HOST_ORIGIN_ENV]) ?? readPublishedHostOrigin();
  const token = process.env[SHARED_SERENA_TOKEN_ENV];
  if (!origin || !token) throw new Error('The shared Serena endpoint is unavailable.');
  const headers = new Headers({ authorization: `Bearer ${token}` });
  if (workspace) headers.set(SHARED_SERENA_WORKSPACE_HEADER, encodeURIComponent(workspace));
  return new StreamableHTTPClientTransport(new URL(SHARED_SERENA_PATH, origin), {
    requestInit: { headers, redirect: 'error' },
    fetch: cancellableFetch(),
  });
}


function cancellableFetch(): typeof fetch {
  const pending = new Map<string | number, AbortController>();
  return async (input, init) => {
    if (init?.method !== 'POST' || typeof init.body !== 'string') return fetch(input, init);
    const body: unknown = JSON.parse(init.body);
    const cancelled = CancelledNotificationSchema.safeParse(body);
    if (cancelled.success) {
      const { requestId } = cancelled.data.params;
      if (requestId !== undefined) pending.get(requestId)?.abort();
      return new Response(null, { status: 202 });
    }
    const request = JSONRPCRequestSchema.safeParse(body);
    if (!request.success) return fetch(input, init);

    const { id } = request.data;
    const controller = new AbortController();
    pending.set(id, controller);
    const signal = init.signal ? AbortSignal.any([controller.signal, init.signal]) : controller.signal;
    try {
      return await fetch(input, { ...init, signal });
    } finally {
      pending.delete(id);
    }
  };
}
