import http from "node:http";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";

/**
 * A static file server for whatever the agent just built.
 *
 * Opening `file:///…/index.html` looks fine until the page uses fetch, modules,
 * localStorage or history — all of which behave differently, or not at all, on
 * the file protocol. The agent would then "verify" a page that no real user
 * will ever see. Serving over http costs one function call and removes the
 * whole class of false negatives.
 *
 * One server per directory, reused; the port is picked by the OS so two
 * projects never collide.
 */

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".htm": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".avif": "image/avif",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".otf": "font/otf",
  ".map": "application/json",
  ".txt": "text/plain; charset=utf-8",
  ".wasm": "application/wasm",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
};

export interface StaticSite {
  dir: string;
  url: string;
  port: number;
  spa: boolean;
  server: http.Server;
  /** every request the server answered, for the rare "did it even ask?" question */
  hits: number;
}

const sites = new Map<string, StaticSite>();

const key = (dir: string) => path.resolve(dir).toLowerCase();

export const listSites = () => [...sites.values()];
export const siteFor = (dir: string) => sites.get(key(dir));

export async function serveDirectory(dir: string, opts: { spa?: boolean } = {}): Promise<StaticSite> {
  const root = path.resolve(dir);
  const existing = sites.get(key(root));
  if (existing) {
    existing.spa = opts.spa ?? existing.spa;
    return existing;
  }
  const stat = await fsp.stat(root).catch(() => null);
  if (!stat?.isDirectory()) throw new Error(`Not a directory: ${dir}`);

  const site: StaticSite = { dir: root, url: "", port: 0, spa: Boolean(opts.spa), server: null as any, hits: 0 };

  const server = http.createServer(async (req, res) => {
    site.hits++;
    try {
      const pathname = decodeURIComponent(new URL(req.url || "/", "http://localhost").pathname);
      let file = path.join(root, pathname);

      // A path that escapes the served directory is a bug or an attack; either
      // way it must not read the rest of the disk.
      if (!path.resolve(file).startsWith(root)) {
        res.writeHead(403, { "content-type": "text/plain" });
        return res.end("Forbidden");
      }

      if (fs.existsSync(file) && fs.statSync(file).isDirectory()) file = path.join(file, "index.html");
      if (!fs.existsSync(file)) {
        // A client-routed app answers every unknown path with its shell; a
        // plain static site should say 404 so a broken href is visible.
        if (site.spa && fs.existsSync(path.join(root, "index.html"))) file = path.join(root, "index.html");
        else {
          res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
          return res.end(`404 — no such file: ${pathname}`);
        }
      }

      const buf = await fsp.readFile(file);
      res.writeHead(200, {
        "content-type": MIME[path.extname(file).toLowerCase()] ?? "application/octet-stream",
        "content-length": buf.length,
        // The agent edits the file and reloads a second later; a cached copy
        // would have it reviewing the version it just replaced.
        "cache-control": "no-store",
      });
      res.end(buf);
    } catch (err: any) {
      res.writeHead(500, { "content-type": "text/plain; charset=utf-8" });
      res.end(String(err?.message ?? err));
    }
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });

  site.server = server;
  site.port = (server.address() as any).port;
  site.url = `http://127.0.0.1:${site.port}`;
  sites.set(key(root), site);
  return site;
}

export function stopSite(dir: string): boolean {
  const site = sites.get(key(dir));
  if (!site) return false;
  site.server.close();
  sites.delete(key(dir));
  return true;
}

export function stopAllSites() {
  for (const site of sites.values()) site.server.close();
  sites.clear();
}
