// HTTP on the tunnel host (INTERFACES.md §5): GET/HEAD only and only for a household member. The web shell from
// <root>/web (index.html for app routes), its bootstrap, avatars and the sealed GenUI frame. /api/* and the plain
// WebSocket stay the daemon's (403 on this host).
import { existsSync, statSync } from "node:fs";
import { extname, join, normalize } from "node:path";
import type { AccessResult } from "./access";
import type { Agents } from "./agents";
import type { Person } from "./people";

const SHELL_CSP = [
  "default-src 'self'",
  "script-src 'self' 'wasm-unsafe-eval'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' blob: data:",
  "font-src 'self' data:",
  "connect-src 'self'",
  "worker-src 'self'",
  "manifest-src 'self'",
  "frame-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "frame-ancestors 'none'",
].join("; ");
const FRAME_CSP =
  "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:";
const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".webmanifest": "application/manifest+json",
  ".wasm": "application/wasm",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".txt": "text/plain; charset=utf-8",
};
/** Always revalidated: the page, its service worker and manifest name the hashed files of the current build. */
const REVALIDATED = new Set(["/index.html", "/sw.js", "/manifest.webmanifest"]);

export interface TunnelHttp {
  root: string;
  identify(request: Request): Promise<AccessResult>;
  agents: Agents;
  bootstrap(person: Person): unknown;
}

function file(path: string, request: Request, headers: Record<string, string>): Response {
  const type = TYPES[extname(path).toLowerCase()] ?? "application/octet-stream";
  const all = { "Content-Type": type, "X-Content-Type-Options": "nosniff", ...headers };
  if (request.method === "HEAD")
    return new Response(null, {
      headers: { ...all, "Content-Length": String(statSync(path).size) },
    });
  return new Response(Bun.file(path), { headers: all });
}

export async function serveTunnelHttp(
  request: Request,
  options: TunnelHttp,
): Promise<Response | undefined> {
  if (request.method !== "GET" && request.method !== "HEAD") return undefined;
  const { pathname } = new URL(request.url);
  if (/^\/(ws|api)(\/|$)/.test(pathname)) return undefined;
  const who = await options.identify(request);
  if ("refused" in who) return new Response("Forbidden", { status: 403 });
  if (pathname === "/trustme/bootstrap.json")
    return Response.json(options.bootstrap(who.person), {
      headers: { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" },
    });
  const avatar = /^\/trustme\/avatars\/([a-z0-9-]{1,32})$/.exec(pathname);
  if (avatar) return serveAvatar(request, options, avatar[1]!);
  const web = join(options.root, "web");
  if (pathname === "/genui/frame") {
    const frame = join(web, "genui", "frame.html");
    if (!existsSync(frame)) return new Response("Not found", { status: 404 });
    return file(frame, request, {
      "Cache-Control": "no-cache, no-transform",
      "Content-Security-Policy": FRAME_CSP,
    });
  }
  return serveShell(request, web, pathname);
}

function serveAvatar(request: Request, options: TunnelHttp, id: string): Response {
  const owner = options.agents.people.byId(id);
  const path = owner ? options.agents.avatarPath(owner) : undefined;
  if (!path || !existsSync(path)) return new Response("Not found", { status: 404 });
  return file(path, request, { "Cache-Control": "private, no-cache" });
}

/** The site's path for a URL path: index.html for the root, undefined for anything outside the site. */
function sitePath(pathname: string): string | undefined {
  let relative: string;
  try {
    relative = normalize(decodeURIComponent(pathname));
  } catch {
    // A malformed escape names no file.
    return undefined;
  }
  if (!relative.startsWith("/") || relative.includes("\0") || relative.split("/").includes(".."))
    return undefined;
  return relative === "/" ? "/index.html" : relative;
}

// `no-transform`: edge proxies (Cloudflare's Rocket Loader, minification) serve the shell's bytes as built.
function cacheControl(relative: string): string {
  if (REVALIDATED.has(relative) || relative.endsWith(".html")) return "no-cache, no-transform";
  return relative.startsWith("/assets/")
    ? "public, max-age=31536000, immutable, no-transform"
    : "no-cache, no-transform";
}

function serveShell(request: Request, web: string, pathname: string): Response {
  let relative = sitePath(pathname);
  if (!relative) return new Response("Not found", { status: 404 });
  let path = join(web, relative);
  if (!existsSync(path) || !statSync(path).isFile()) {
    // App routes have no extension; a missing asset stays missing.
    if (extname(relative)) return new Response("Not found", { status: 404 });
    relative = "/index.html";
    path = join(web, relative);
    if (!existsSync(path)) return new Response("The web shell is not installed", { status: 503 });
  }
  const html = relative.endsWith(".html");
  return file(path, request, {
    "Cache-Control": cacheControl(relative),
    ...(html ? { "Content-Security-Policy": SHELL_CSP, "Referrer-Policy": "no-referrer" } : {}),
  });
}
