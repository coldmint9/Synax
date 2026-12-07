









import { createReadStream } from "node:fs";
import { realpath, stat } from "node:fs/promises";
import http from "node:http";
import path from "node:path";

const MIME_TYPES: Readonly<Record<string, string>> = {
  ".html": "text/html; charset=utf-8",
  ".htm": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".txt": "text/plain; charset=utf-8",
};

export interface BrowserPreview {
  
  origin: string;
  
  root: string;
  close(): Promise<void>;
}







export async function resolvePreviewFile(
  root: string,
  pathname: string,
): Promise<string | null> {
  let decoded: string;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return null;
  }
  const relative = decoded.replace(/^\/+/, "");
  if (relative.split("/").some((part) => part.startsWith("."))) return null;
  const canonicalRoot = await realpath(root).catch(() => null);
  if (!canonicalRoot) return null;
  let candidate = path.resolve(canonicalRoot, relative || "index.html");
  if (candidate !== canonicalRoot && !candidate.startsWith(`${canonicalRoot}${path.sep}`))
    return null;
  if ((await stat(candidate).catch(() => null))?.isDirectory())
    candidate = path.join(candidate, "index.html");
  const real = await realpath(candidate).catch(() => null);
  if (!real || !real.startsWith(`${canonicalRoot}${path.sep}`)) return null;
  return real;
}


export async function startPreviewServer(root: string): Promise<BrowserPreview> {
  const canonicalRoot = await realpath(root).catch(() => null);
  if (!canonicalRoot) throw new Error(`Preview root does not exist: ${root}`);
  if (!(await stat(canonicalRoot)).isDirectory())
    throw new Error(`Preview root is not a directory: ${root}`);

  const server = http.createServer((request, response) => {
    void (async () => {
      const method = request.method ?? "GET";
      if (method !== "GET" && method !== "HEAD") {
        response.writeHead(405, { allow: "GET, HEAD" }).end();
        return;
      }
      const file = await resolvePreviewFile(
        canonicalRoot,
        (request.url ?? "/").split("?")[0] ?? "/",
      );
      const size = file ? (await stat(file).catch(() => null))?.size : undefined;
      if (!file || size === undefined) {
        response
          .writeHead(404, { "content-type": "text/plain; charset=utf-8" })
          .end("Not found inside the preview root.");
        return;
      }
      response.writeHead(200, {
        "content-type":
          MIME_TYPES[path.extname(file).toLowerCase()] ?? "application/octet-stream",
        "content-length": String(size),
        "cache-control": "no-store",
      });
      if (method === "HEAD") {
        response.end();
        return;
      }
      createReadStream(file).pipe(response);
    })().catch(() => {
      if (!response.headersSent) response.writeHead(500).end();
      else response.end();
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject);
      resolve();
    });
  });
  const address = server.address();
  if (!address || typeof address === "string") {
    server.close();
    throw new Error("Preview server did not bind a loopback port.");
  }
  return {
    origin: `http://127.0.0.1:${address.port}`,
    root: canonicalRoot,
    close: async () => {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}
