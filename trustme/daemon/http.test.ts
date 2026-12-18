import { expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { brotliCompressSync, brotliDecompressSync, gunzipSync, gzipSync } from "node:zlib";
import type { AccessResult } from "./access";
import { Agents } from "./agents";
import { serveTunnelHttp, webBootstrap } from "./http";
import { People } from "./people";
import { WIDGET_FRAME_HELLO } from "../../packages/protocol/src/trustme/genui-core";

async function site() {
  const root = await mkdtemp(join(tmpdir(), "trustme-http-"));
  await mkdir(join(root, "web", "assets"), { recursive: true });
  await mkdir(join(root, "daemon", "avatars"), { recursive: true });
  await writeFile(join(root, "web", "index.html"), "<!doctype html><title>Trustme</title>");
  await writeFile(join(root, "web", "sw.js"), "self.addEventListener('fetch', () => {});");
  await writeFile(join(root, "web", "manifest.webmanifest"), JSON.stringify({ name: "Trustme" }));
  await mkdir(join(root, "web", "icons"), { recursive: true });
  await writeFile(
    join(root, "web", "icons", "icon-192.0123456789.png"),
    new Uint8Array([137, 80, 78, 71]),
  );
  await writeFile(
    join(root, "web", "icons", "maskable-512.abcdef0123.png"),
    new Uint8Array([137, 80, 78, 71]),
  );
  await writeFile(join(root, "web", "assets", "app-1a2b.js"), "console.log(1)");
  // As the packager writes them: hashed names, with a .br and a .gz beside the larger files.
  const wasm = new Uint8Array(4096).map((_, i) => (i * 7) % 13);
  await writeFile(join(root, "web", "nsh.0123456789.wasm"), wasm);
  await writeFile(join(root, "web", "nsh.0123456789.wasm.br"), brotliCompressSync(wasm));
  await writeFile(join(root, "web", "nsh.0123456789.wasm.gz"), gzipSync(wasm));
  await writeFile(join(root, "web", "small.abcdef0123.js"), "export {}");
  await mkdir(join(root, "web", "browser.fedcba9876"), { recursive: true });
  await writeFile(join(root, "web", "browser.fedcba9876", "runtime.js"), "export const a = 1");
  // The page is edited after packaging, so this sibling is stale and must never be served.
  await writeFile(
    join(root, "web", "index.html.br"),
    brotliCompressSync("<!doctype html><title>Old</title>"),
  );
  await writeFile(join(root, "daemon", "avatars", "sam.png"), new Uint8Array([137, 80, 78, 71]));
  await writeFile(
    join(root, "daemon", "people.json"),
    JSON.stringify({
      access: { team: "household.cloudflareaccess.com", aud: ["aud"] },
      local: "sam",
      people: [{ id: "sam", name: "Sam", avatar: "avatars/sam.png" }],
    }),
  );
  const people = new People(join(root, "daemon", "people.json"));
  const agents = new Agents(root, people, {
    projects: async () => [],
    sessionFolder: async () => null,
    createSession: async () => "ses_x",
    changed() {},
  });
  let signedIn = true;
  const serve = (path: string, method = "GET", headers: Record<string, string> = {}) =>
    serveTunnelHttp(new Request(`https://trustme.example.test${path}`, { method, headers }), {
      root,
      agents,
      identify: async (): Promise<AccessResult> =>
        signedIn ? { person: people.byId("sam")! } : { refused: "no Access assertion" },
      bootstrap: (person) =>
        webBootstrap(
          { serverId: "srv", e2eePublicKey: "key", daemonVersion: "1" },
          agents.personView(person),
        ),
    });
  return { root, serve, wasm, signOut: () => (signedIn = false) };
}

test("the tunnel host serves the web shell, its bootstrap and avatars to a household member", async () => {
  const s = await site();
  try {
    const index = (await s.serve("/"))!;
    expect(index.status).toBe(200);
    expect(index.headers.get("cache-control")).toBe("no-cache, no-transform");
    expect(index.headers.get("content-security-policy")).toContain(
      "script-src 'self' 'wasm-unsafe-eval'",
    );
    expect(await index.text()).toContain("Trustme");
    const route = (await s.serve("/session/ses_1"))!;
    expect(route.status).toBe(200);
    expect(await route.text()).toContain("<title>Trustme</title>");
    expect((await s.serve("/assets/app-1a2b.js"))!.headers.get("cache-control")).toContain(
      "immutable",
    );
    expect((await s.serve("/sw.js"))!.headers.get("cache-control")).toBe("no-cache, no-transform");
    expect((await s.serve("/assets/missing.js"))!.status).toBe(404);
    expect((await s.serve("/%2e%2e/daemon/people.json"))!.status).toBe(404);
    const boot = (await s.serve("/trustme/bootstrap.json"))!;
    expect(boot.headers.get("cache-control")).toBe("no-store");
    expect(await boot.json()).toEqual({
      serverId: "srv",
      e2eePublicKey: "key",
      daemonVersion: "1",
      // Who is signed in, without their picture: the page shows it from trustme.people.list, and it would be most of this read.
      me: { id: "sam", name: "Sam", seesAll: false },
    });
    expect((await s.serve("/trustme/avatars/sam"))!.headers.get("content-type")).toBe("image/png");
    expect((await s.serve("/trustme/avatars/nobody"))!.status).toBe(404);
    // The widget frame, sealed by its own policy and embeddable by the shell's origin only (frame-src 'self').
    const frame = (await s.serve("/genui/frame"))!;
    expect(frame.status).toBe(200);
    const framePolicy = frame.headers.get("content-security-policy");
    expect(framePolicy).toContain("sandbox allow-scripts");
    expect(framePolicy).toContain("frame-ancestors 'self'");
    expect(framePolicy).toContain("connect-src 'none'");
    // no-transform keeps Cloudflare's Rocket Loader from rewriting the widget's script into one the policy refuses.
    expect(frame.headers.get("cache-control")).toBe("private, no-cache, no-transform");
    expect(await frame.text()).toContain(WIDGET_FRAME_HELLO);
    expect(await (await s.serve("/genui/frame", "HEAD"))!.text()).toBe("");
    expect(index.headers.get("content-security-policy")).toContain("frame-src 'self'");
  } finally {
    await rm(s.root, { recursive: true, force: true });
  }
});

test("without a household identity the tunnel host refuses; the API, sockets and writes stay the daemon's", async () => {
  const s = await site();
  try {
    expect(await s.serve("/api/status")).toBeUndefined();
    expect(await s.serve("/ws")).toBeUndefined();
    expect(await s.serve("/", "POST")).toBeUndefined();
    s.signOut();
    expect((await s.serve("/"))!.status).toBe(403);
    expect((await s.serve("/trustme/bootstrap.json"))!.status).toBe(403);
    expect((await s.serve("/genui/frame"))!.status).toBe(403);
  } finally {
    await rm(s.root, { recursive: true, force: true });
  }
});

test("the install files go out with their types: the manifest and worker revalidated, the icons immutable, all signed in", async () => {
  const s = await site();
  try {
    const manifest = (await s.serve("/manifest.webmanifest"))!;
    expect(manifest.status).toBe(200);
    expect(manifest.headers.get("content-type")).toBe("application/manifest+json");
    expect(manifest.headers.get("cache-control")).toBe("no-cache, no-transform");
    expect(await manifest.json()).toEqual({ name: "Trustme" });
    // A new build's worker is found at the next check, never served from a cache.
    const worker = (await s.serve("/sw.js"))!;
    expect(worker.headers.get("content-type")).toBe("text/javascript; charset=utf-8");
    expect(worker.headers.get("cache-control")).toBe("no-cache, no-transform");
    for (const icon of ["/icons/icon-192.0123456789.png", "/icons/maskable-512.abcdef0123.png"]) {
      const response = (await s.serve(icon))!;
      expect([icon, response.status, response.headers.get("content-type")]).toEqual([
        icon,
        200,
        "image/png",
      ]);
      expect(response.headers.get("cache-control")).toBe(
        "public, max-age=31536000, immutable, no-transform",
      );
    }
    // The page lets the browser read its manifest, icons and worker from its own origin.
    const csp = (await s.serve("/"))!.headers.get("content-security-policy") ?? "";
    for (const rule of ["manifest-src 'self'", "worker-src 'self'", "img-src 'self'"])
      expect(csp).toContain(rule);
    // Like everything the tunnel serves, they need a household member: the browser sends the Access cookie with them.
    s.signOut();
    for (const path of ["/manifest.webmanifest", "/sw.js", "/icons/icon-192.0123456789.png"])
      expect((await s.serve(path))!.status).toBe(403);
  } finally {
    await rm(s.root, { recursive: true, force: true });
  }
});

test("hashed files are immutable and served precompressed; the page and PWA files are revalidated and compressed from their bytes", async () => {
  const s = await site();
  try {
    const wasm = "/nsh.0123456789.wasm";
    const immutable = "public, max-age=31536000, immutable, no-transform";
    const both = (await s.serve(wasm, "GET", { "accept-encoding": "gzip, deflate, br" }))!;
    expect(both.headers.get("cache-control")).toBe(immutable);
    expect(both.headers.get("content-encoding")).toBe("br");
    expect(both.headers.get("vary")).toBe("Accept-Encoding");
    expect(both.headers.get("content-type")).toBe("application/wasm");
    expect(new Uint8Array(brotliDecompressSync(new Uint8Array(await both.arrayBuffer())))).toEqual(
      s.wasm,
    );

    const gz = (await s.serve(wasm, "GET", { "accept-encoding": "gzip" }))!;
    expect(gz.headers.get("content-encoding")).toBe("gzip");
    expect(new Uint8Array(gunzipSync(new Uint8Array(await gz.arrayBuffer())))).toEqual(s.wasm);
    // A refused encoding (q=0) is not taken.
    const refused = (await s.serve(wasm, "GET", { "accept-encoding": "br;q=0, gzip;q=0.5" }))!;
    expect(refused.headers.get("content-encoding")).toBe("gzip");

    const plain = (await s.serve(wasm))!;
    expect(plain.headers.get("content-encoding")).toBeNull();
    expect(plain.headers.get("vary")).toBe("Accept-Encoding");
    expect(new Uint8Array(await plain.arrayBuffer())).toEqual(s.wasm);

    const head = (await s.serve(wasm, "HEAD", { "accept-encoding": "br" }))!;
    expect(head.headers.get("content-encoding")).toBe("br");
    expect(head.headers.get("content-length")).toBe(String(brotliCompressSync(s.wasm).byteLength));
    expect(await head.text()).toBe("");

    // No sibling: immutable, no encoding. A hashed folder counts as hashed.
    const small = (await s.serve("/small.abcdef0123.js", "GET", { "accept-encoding": "br" }))!;
    expect(small.headers.get("cache-control")).toBe(immutable);
    expect(small.headers.get("content-encoding")).toBeNull();
    expect(small.headers.get("vary")).toBeNull();
    expect((await s.serve("/browser.fedcba9876/runtime.js"))!.headers.get("cache-control")).toBe(
      immutable,
    );

    // The page has a stale sibling from before the packager's edits: the daemon compresses the page's own bytes instead.
    const page = (await s.serve("/", "GET", { "accept-encoding": "gzip, deflate, br" }))!;
    expect(page.headers.get("cache-control")).toBe("no-cache, no-transform");
    expect(page.headers.get("content-encoding")).toBe("br");
    expect(page.headers.get("vary")).toBe("Accept-Encoding");
    expect(page.headers.get("content-type")).toBe("text/html; charset=utf-8");
    const pageBytes = new Uint8Array(await page.arrayBuffer());
    expect(new TextDecoder().decode(brotliDecompressSync(pageBytes))).toBe(
      "<!doctype html><title>Trustme</title>",
    );
    const pageHead = (await s.serve("/", "HEAD", { "accept-encoding": "br" }))!;
    expect(pageHead.headers.get("content-length")).toBe(String(pageBytes.byteLength));
    const pageGz = (await s.serve("/session/ses_1", "GET", { "accept-encoding": "gzip" }))!;
    expect(pageGz.headers.get("content-encoding")).toBe("gzip");
    expect(
      new TextDecoder().decode(gunzipSync(new Uint8Array(await pageGz.arrayBuffer()))),
    ).toContain("<title>Trustme</title>");
    const plainPage = (await s.serve("/"))!;
    expect(plainPage.headers.get("content-encoding")).toBeNull();
    expect(await plainPage.text()).toBe("<!doctype html><title>Trustme</title>");
    // A new build's page is compressed afresh.
    await writeFile(
      join(s.root, "web", "index.html"),
      "<!doctype html><title>Trustme, rebuilt</title>",
    );
    const rebuilt = (await s.serve("/", "GET", { "accept-encoding": "br" }))!;
    expect(
      new TextDecoder().decode(brotliDecompressSync(new Uint8Array(await rebuilt.arrayBuffer()))),
    ).toContain("rebuilt");
    const manifest = (await s.serve("/manifest.webmanifest", "GET", { "accept-encoding": "br" }))!;
    expect(manifest.headers.get("content-encoding")).toBe("br");
    expect(
      JSON.parse(
        new TextDecoder().decode(
          brotliDecompressSync(new Uint8Array(await manifest.arrayBuffer())),
        ),
      ),
    ).toEqual({ name: "Trustme" });
  } finally {
    await rm(s.root, { recursive: true, force: true });
  }
});
