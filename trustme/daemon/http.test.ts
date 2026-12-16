import { expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AccessResult } from "./access";
import { Agents } from "./agents";
import { serveTunnelHttp } from "./http";
import { People } from "./people";
import { WIDGET_FRAME_HELLO } from "../../packages/protocol/src/trustme/genui-core";

async function site() {
  const root = await mkdtemp(join(tmpdir(), "trustme-http-"));
  await mkdir(join(root, "web", "assets"), { recursive: true });
  await mkdir(join(root, "daemon", "avatars"), { recursive: true });
  await writeFile(join(root, "web", "index.html"), "<!doctype html><title>Trustme</title>");
  await writeFile(join(root, "web", "sw.js"), "self.addEventListener('fetch', () => {});");
  await writeFile(join(root, "web", "assets", "app-1a2b.js"), "console.log(1)");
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
  const serve = (path: string, method = "GET") =>
    serveTunnelHttp(new Request(`https://trustme.example.test${path}`, { method }), {
      root,
      agents,
      identify: async (): Promise<AccessResult> =>
        signedIn ? { person: people.byId("sam")! } : { refused: "no Access assertion" },
      bootstrap: (person) => ({
        serverId: "srv",
        e2eePublicKey: "key",
        daemonVersion: "1",
        me: agents.personView(person),
      }),
    });
  return { root, serve, signOut: () => (signedIn = false) };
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
      me: { id: "sam", name: "Sam", seesAll: false, avatar: "data:image/png;base64,iVBORw==" },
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
