import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  resolvePreviewFile,
  startPreviewServer,
  type BrowserPreview,
} from "../browser-preview.js";

const running: BrowserPreview[] = [];
const roots: string[] = [];

afterEach(async () => {
  await Promise.all(running.splice(0).map((preview) => preview.close()));
  for (const root of roots.splice(0)) {
    
    const { rmSync } = await import("node:fs");
    rmSync(root, { recursive: true, force: true });
  }
});

function fixture(): string {
  const root = mkdtempSync(path.join(tmpdir(), "synax-preview-"));
  roots.push(root);
  writeFileSync(path.join(root, "index.html"), "<!doctype html><title>ok</title>");
  mkdirSync(path.join(root, "assets"));
  writeFileSync(path.join(root, "assets", "app.js"), "export const ok = 1;");
  writeFileSync(path.join(root, ".env"), "SECRET=1");
  return root;
}


function rawStatus(origin: string, rawPath: string): Promise<number> {
  const { hostname, port } = new URL(origin);
  return new Promise((resolve, reject) => {
    const request = http.request(
      { hostname, port, path: rawPath, method: "GET" },
      (response) => {
        response.resume();
        resolve(response.statusCode ?? 0);
      },
    );
    request.on("error", reject);
    request.end();
  });
}

describe("browser preview server", () => {
  it("serves index.html and nested assets with their content type", async () => {
    const preview = await startPreviewServer(fixture());
    running.push(preview);
    const index = await fetch(`${preview.origin}/`);
    expect(index.status).toBe(200);
    expect(index.headers.get("content-type")).toContain("text/html");
    const asset = await fetch(`${preview.origin}/assets/app.js`);
    expect(asset.status).toBe(200);
    expect(asset.headers.get("content-type")).toContain("text/javascript");
  });

  it("stays inside the root and refuses dotfiles and writes", async () => {
    const root = fixture();
    writeFileSync(path.join(path.dirname(root), "outside.txt"), "nope");
    const preview = await startPreviewServer(root);
    running.push(preview);
    expect(await rawStatus(preview.origin, "/../outside.txt")).toBe(404);
    expect(await rawStatus(preview.origin, "/%2e%2e/outside.txt")).toBe(404);
    expect(await fetch(`${preview.origin}/.env`)).toMatchObject({ status: 404 });
    expect((await fetch(preview.origin, { method: "POST" })).status).toBe(405);
  });

  it("refuses a symlink that points outside the root", async () => {
    const root = fixture();
    const outside = path.join(path.dirname(root), "outside-link-target.txt");
    writeFileSync(outside, "nope");
    symlinkSync(outside, path.join(root, "link.txt"));
    const preview = await startPreviewServer(root);
    running.push(preview);
    expect(await resolvePreviewFile(root, "/link.txt")).toBeNull();
    expect(await rawStatus(preview.origin, "/link.txt")).toBe(404);
  });
});
