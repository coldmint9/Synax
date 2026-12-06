import type { MiddlewareHandler } from "hono";
import { bodyLimit } from "hono/body-limit";










export const DEFAULT_API_BODY_LIMIT_BYTES = 16 * 1024 * 1024;





export function usesRouteBodyLimit(pathname: string): boolean {
  return /^\/api\/agent-runtime\/assets\/?$/.test(pathname);
}

export function apiBodyLimit(
  maxSize = DEFAULT_API_BODY_LIMIT_BYTES,
): MiddlewareHandler {
  const limit = bodyLimit({
    maxSize,
    onError: (c) =>
      c.json(
        {
          error: `Request body exceeds ${Math.floor(maxSize / (1024 * 1024))} MiB.`,
          code: "PAYLOAD_TOO_LARGE",
        },
        413,
      ),
  });
  return (c, next) => (usesRouteBodyLimit(c.req.path) ? next() : limit(c, next));
}
