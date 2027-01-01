// HTTP on the tunnel host: GET/HEAD only and only for a household member. The web shell from
// <root>/web (index.html for app routes), its bootstrap, avatars and the sealed GenUI frame. /api/* and the plain
// WebSocket stay the daemon's (403 on this host).
import { existsSync, readFileSync, statSync } from "node:fs";
import { extname, join, normalize } from "node:path";
import { brotliCompressSync } from "node:zlib";
import type { WebBootstrap } from "@hoorse/protocol/trustme/views";
import type { AccessResult } from "./access";
import type { Agents, SignedInPerson } from "./agents";
import { GENUI_FRAME_PATH, genuiFrameResponse } from "./genui/frame";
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
/**
 * NSH names every file it packages `<name>.<10 hex>.<ext>` and every shared folder `<name>.<10 hex>/`; only the page, the
 * manifest and the PWA files above keep a plain name. A hashed path names its bytes for good.
 */
const HASHED = /\.[0-9a-f]{10}(?:\.[A-Za-z0-9]+|\/)/;
/** The packager writes these beside a hashed file (the .wasm of 9.9 MB is 2.5 MB as .br), best first. */
const PRECOMPRESSED = [
  { encoding: "br", suffix: ".br" },
  { encoding: "gzip", suffix: ".gz" },
] as const;

/** Unhashed text the daemon compresses itself: the page and its PWA files, a few KB each and on every load's path. */
const COMPRESSED_HERE = new Set([".html", ".js", ".webmanifest", ".json"]);
/** Their compressed bytes by path, for the size and time the file had then (a new build replaces them). */
const compressedHere = new Map<
  string,
  { stamp: string; br: Uint8Array<ArrayBuffer>; gzip: Uint8Array<ArrayBuffer> }
>();

export interface TunnelHttp {
  root: string;
  identify(request: Request): Promise<AccessResult>;
  agents: Agents;
  bootstrap(person: Person): unknown;
}

/**
 * /trustme/bootstrap.json: the daemon's key and who is signed in. The page needs the person before its
 * first frame and shows their picture from `trustme.people.list`; inline, the picture would be nearly all of this read.
 */
export function webBootstrap(
  host: Omit<WebBootstrap, "me">,
  me: SignedInPerson,
): WebBootstrap & { me: SignedInPerson } {
  return { ...host, me: { id: me.id, name: me.name, seesAll: me.seesAll } };
}

function file(path: string, request: Request, headers: Record<string, string>): Response {
  const type = TYPES[extname(path).toLowerCase()] ?? "application/octet-stream";
  const all = { "Content-Type": type, "X-Content-Type-Options": "nosniff", ...headers };
  // The content type and length are the served bytes'; a precompressed sibling is served for the file's own path.
  const own = compressHere(path, request, all);
  if (own)
    return new Response(request.method === "HEAD" ? null : own, {
      headers: { ...all, "Content-Length": String(own.byteLength) },
    });
  const sent = precompressed(path, request, all);
  if (request.method === "HEAD")
    return new Response(null, {
      headers: { ...all, "Content-Length": String(statSync(sent).size) },
    });
  return new Response(Bun.file(sent), { headers: all });
}

/**
 * An unhashed page or PWA file compressed from its current bytes, with its Content-Encoding in `headers`, or undefined
 * when the request takes neither encoding or the file is not one of them. `no-transform` stops Cloudflare compressing,
 * and the packager's siblings of these files are stale (`precompressed`).
 */
function compressHere(
  path: string,
  request: Request,
  headers: Record<string, string>,
): Uint8Array<ArrayBuffer> | undefined {
  if (HASHED.test(path) || !COMPRESSED_HERE.has(extname(path).toLowerCase())) return undefined;
  headers["Vary"] = "Accept-Encoding";
  const accepted = accepts(request);
  const encoding = (["br", "gzip"] as const).find((name) => accepted.has(name));
  if (!encoding) return undefined;
  const { size, mtimeMs } = statSync(path);
  const stamp = `${size}:${mtimeMs}`;
  let entry = compressedHere.get(path);
  if (entry?.stamp !== stamp) {
    const bytes = readFileSync(path);
    entry = {
      stamp,
      br: new Uint8Array(brotliCompressSync(bytes)),
      gzip: new Uint8Array(Bun.gzipSync(bytes)),
    };
    compressedHere.set(path, entry);
  }
  headers["Content-Encoding"] = encoding;
  return entry[encoding];
}

/** The encodings a request accepts (a `q=0` token refuses one). */
function accepts(request: Request): Set<string> {
  const accepted = new Set<string>();
  for (const part of (request.headers.get("accept-encoding") ?? "").split(",")) {
    const [token, ...params] = part.trim().toLowerCase().split(";");
    const refused = params.some((param) => /^\s*q=0(?:\.0*)?\s*$/.test(param));
    if (token && !refused) accepted.add(token);
  }
  return accepted;
}

/**
 * The precompressed sibling the request can take, with its Content-Encoding in `headers`. Only hashed files have one
 * worth trusting: the page and manifest are edited after packaging, which leaves their siblings stale.
 */
function precompressed(path: string, request: Request, headers: Record<string, string>): string {
  if (!HASHED.test(path)) return path;
  const siblings = PRECOMPRESSED.filter(({ suffix }) => existsSync(path + suffix));
  if (siblings.length === 0) return path;
  headers["Vary"] = "Accept-Encoding";
  const accepted = accepts(request);
  const pick = siblings.find(({ encoding }) => accepted.has(encoding));
  if (!pick) return path;
  headers["Content-Encoding"] = pick.encoding;
  return path + pick.suffix;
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
  if (avatar) return serveAvatar(request, options, avatar[1]);
  const web = join(options.root, "web");
  if (pathname === GENUI_FRAME_PATH) return genuiFrameResponse(request.method);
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
  return relative.startsWith("/assets/") || HASHED.test(relative)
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
