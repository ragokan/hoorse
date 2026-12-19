// Settings RPCs on the daemon: Profile (trustme.people.update), Providers (keys set, never read back; free tests),
// Google (each person's own account, the consent answer on the tunnel host) and Archived agents with their pictures.
import { afterEach, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createLogger } from "../../packages/server/src/server/logger";
import { AccessCerts } from "./access";
import { AgentError } from "./agents";
import { BusyCalls } from "./busy";
import { createTrustmeExtension } from "./extension";
import { GoogleConnections } from "./google";
import { People } from "./people";
import { updateProfile } from "./profile";
import { Providers } from "./providers";

const TEAM = "household.cloudflareaccess.com";
const AUD = "aud-fixture";
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
const NEON_KEY = "fake-neon-key-for-tests";
const IMAGE_KEY = "fake-image-key-for-tests";
const NEW_KEY = "fake-new-key-for-tests";

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

async function household() {
  const root = await mkdtemp(join(tmpdir(), "trustme-settings-rpc-"));
  roots.push(root);
  await mkdir(join(root, "daemon"), { recursive: true });
  await mkdir(join(root, "opencode", "config", "opencode"), { recursive: true });
  await writeFile(
    join(root, "daemon", "people.json"),
    JSON.stringify({
      access: { team: TEAM, aud: [AUD] },
      local: "alex",
      people: [
        { id: "alex", name: "Alex", email: "alex@example.test", note: "kept" },
        { id: "sam", name: "Sam", email: "sam@example.test" },
      ],
    }),
  );
  await writeFile(
    join(root, "providers.json"),
    JSON.stringify({
      google: { apiKey: NEON_KEY },
      aigateway: {
        baseURL: "https://images.example.test/v1/",
        apiKey: IMAGE_KEY,
        model: "mai-image-2.7",
      },
    }),
  );
  await writeFile(
    join(root, "opencode", "config", "opencode", "opencode.json"),
    JSON.stringify({
      enabled_providers: ["claude-agent", "google", "aigateway"],
      providers: {
        google: { name: "Gemini AI", settings: { apiKey: NEON_KEY } },
        aigateway: {
          name: "AI Gateway",
          settings: { baseURL: "https://images.example.test/v1", apiKey: IMAGE_KEY },
        },
      },
    }),
  );
  const people = new People(join(root, "daemon", "people.json"));
  return { root, people, who: (id: string) => people.byId(id)! };
}

const refusal = async (action: () => unknown) => {
  try {
    await action();
  } catch (error) {
    expect(error).toBeInstanceOf(AgentError);
    if (error instanceof AgentError) return error.message;
  }
  throw new Error("expected a refusal");
};
const json = async (path: string): Promise<unknown> => JSON.parse(await readFile(path, "utf8"));
/** A value inside parsed JSON. */
const at = (value: unknown, ...path: (string | number)[]): unknown =>
  path.reduce<unknown>((node, key) => (indexable(node) ? node[key] : undefined), value);
function indexable(value: unknown): value is Record<string | number, unknown> {
  return typeof value === "object" && value !== null;
}
const urlOf = (input: string | URL | Request) =>
  (input instanceof Request ? input.url : input).toString();
const mode = async (path: string) => (await stat(path)).mode & 0o777;

// ---- Profile ---------------------------------------------------------------------------------

test("Profile: a person renames themselves and sets or removes their picture; the rest of people.json stays", async () => {
  const { root, people, who } = await household();
  expect(updateProfile(people, root, who("alex"), { name: "  Alex   Lane " }).name).toBe(
    "Alex Lane",
  );
  const picture = `data:image/png;base64,${PNG.toString("base64")}`;
  const saved = updateProfile(
    people,
    root,
    who("alex"),
    { avatar: picture },
    () => 1_700_000_000_000,
  );
  expect(saved.avatar).toMatch(/^avatars\/alex-[a-z0-9]+\.png$/);
  expect(await readFile(join(root, "daemon", saved.avatar!))).toEqual(PNG);
  expect(await mode(join(root, "daemon", saved.avatar!))).toBe(0o600);
  const file = await json(join(root, "daemon", "people.json"));
  expect(at(file, "people", 0)).toMatchObject({
    id: "alex",
    name: "Alex Lane",
    email: "alex@example.test",
    note: "kept",
  });
  expect(at(file, "people", 1)).toEqual({ id: "sam", name: "Sam", email: "sam@example.test" });
  expect(at(file, "access")).toEqual({ team: TEAM, aud: [AUD] });
  expect(updateProfile(people, root, who("alex"), { avatar: null }).avatar).toBeUndefined();
  // The earlier picture's file stays where it was: nothing is deleted.
  expect(await readdir(join(root, "daemon", "avatars"))).toHaveLength(1);
});

test("Profile refuses an empty name, a non-picture and a picture over 96 KB, and writes nothing", async () => {
  const { root, people, who } = await household();
  const before = await readFile(join(root, "daemon", "people.json"), "utf8");
  expect(await refusal(() => updateProfile(people, root, who("sam"), { name: "   " }))).toBe(
    "Write a name",
  );
  expect(await refusal(() => updateProfile(people, root, who("sam"), {}))).toBe(
    "Nothing to change",
  );
  const text = `data:image/png;base64,${Buffer.from("not a picture").toString("base64")}`;
  expect(await refusal(() => updateProfile(people, root, who("sam"), { avatar: text }))).toBe(
    "Use a PNG, JPEG or WebP picture",
  );
  const huge = `data:image/png;base64,${Buffer.concat([PNG, Buffer.alloc(100 * 1024)]).toString("base64")}`;
  expect(await refusal(() => updateProfile(people, root, who("sam"), { avatar: huge }))).toBe(
    "Choose a picture up to 96 KB",
  );
  expect(
    await refusal(() =>
      updateProfile(people, root, who("sam"), { avatar: "https://example.test/a.png" }),
    ),
  ).toBe("Use a PNG, JPEG or WebP picture");
  expect(await readFile(join(root, "daemon", "people.json"), "utf8")).toBe(before);
});

// ---- Providers -------------------------------------------------------------------------------

function fakeFetch(answer: (url: string, init: RequestInit) => Response) {
  const calls: { url: string; init: RequestInit }[] = [];
  const impl = Object.assign(
    async (input: string | URL | Request, init: RequestInit = {}) => {
      const url = urlOf(input);
      calls.push({ url, init });
      return answer(url, init);
    },
    { preconnect: () => {} },
  );
  return { impl, calls };
}

test("Providers: the list says which are ready and which need a key, and never carries one", async () => {
  const { root } = await household();
  const reply = new Providers({ root }).list();
  expect(reply).toEqual({
    providers: [
      { id: "google", configured: true, needsKey: true, costsMoney: false },
      { id: "aigateway", configured: true, needsKey: false, costsMoney: false },
    ],
  });
  expect(JSON.stringify(reply)).not.toContain(NEON_KEY);
});

test("Providers: a new key goes to providers.json and the instance's config, keeping every other field", async () => {
  const { root } = await household();
  const providers = new Providers({
    root,
    fetch: fakeFetch(() => new Response("{}", { status: 200 })).impl,
    now: () => 5,
  });
  await providers.test({ id: "google" });
  expect(providers.list().providers[0].lastTest).toEqual({ ok: true, at: 5 });
  const reply = providers.update({ id: "google", apiKey: ` ${NEW_KEY} ` });
  expect(JSON.stringify(reply)).not.toContain(NEW_KEY);
  // A changed key's earlier test no longer describes it.
  expect(reply).toEqual({
    provider: { id: "google", configured: true, needsKey: true, costsMoney: false },
  });
  const config = await json(join(root, "providers.json"));
  expect(at(config, "google")).toEqual({ apiKey: NEW_KEY });
  expect(at(config, "aigateway", "apiKey")).toBe(IMAGE_KEY);
  expect(await mode(join(root, "providers.json"))).toBe(0o600);
  const instance = await json(join(root, "opencode", "config", "opencode", "opencode.json"));
  expect(at(instance, "providers", "google")).toEqual({
    name: "Gemini AI",
    settings: { apiKey: NEW_KEY },
  });
  expect(at(instance, "providers", "aigateway", "settings", "apiKey")).toBe(IMAGE_KEY);
  expect(at(instance, "enabled_providers")).toEqual(["claude-agent", "google", "aigateway"]);
});

test("Providers refuse an unknown provider, a key that isn't one, and any key for the gateway, which needs none", async () => {
  const { root } = await household();
  const providers = new Providers({ root });
  expect(await refusal(() => providers.update({ id: "openai", apiKey: NEW_KEY }))).toBe(
    "No such provider",
  );
  expect(await refusal(() => providers.update({ id: "google", apiKey: "short" }))).toBe(
    "That doesn't look like a key: check what was pasted",
  );
  expect(await refusal(() => providers.update({ id: "google", apiKey: "two words here" }))).toBe(
    "That doesn't look like a key: check what was pasted",
  );
  const before = await json(join(root, "opencode", "config", "opencode", "opencode.json"));
  expect(await refusal(() => providers.update({ id: "aigateway", apiKey: NEW_KEY }))).toBe(
    "AI Gateway needs no key: it holds the provider keys on this host",
  );
  expect(at(await json(join(root, "providers.json")), "aigateway", "apiKey")).toBe(IMAGE_KEY);
  expect(await json(join(root, "opencode", "config", "opencode", "opencode.json"))).toEqual(before);
  // Without the host's address the gateway isn't ready; a key would not make it so.
  await writeFile(join(root, "providers.json"), JSON.stringify({ google: { apiKey: NEON_KEY } }));
  expect(providers.list().providers[1]).toEqual({
    id: "aigateway",
    configured: false,
    needsKey: false,
    costsMoney: false,
  });
  expect(await providers.test({ id: "aigateway" })).toEqual({
    ok: false,
    error: "The image provider's address isn't set on this host",
  });
});

test("Providers: the gateway with its address and no key is ready, and its test goes without a key", async () => {
  const { root } = await household();
  await writeFile(
    join(root, "providers.json"),
    JSON.stringify({
      google: { apiKey: NEON_KEY },
      aigateway: { baseURL: "https://images.example.test/v1" },
    }),
  );
  const fake = fakeFetch(() =>
    Response.json({ error: { message: "prompt is required" } }, { status: 400 }),
  );
  const providers = new Providers({ root, fetch: fake.impl, now: () => 9 });
  expect(providers.list().providers[1]).toEqual({
    id: "aigateway",
    configured: true,
    needsKey: false,
    costsMoney: false,
  });
  expect(await providers.test({ id: "aigateway" })).toEqual({ ok: true });
  expect(fake.calls[0].url).toBe("https://images.example.test/v1/images/generations");
  expect(fake.calls[0].init.headers).toEqual({ "Content-Type": "application/json" });
  // Neon still needs its key.
  await writeFile(
    join(root, "providers.json"),
    JSON.stringify({ aigateway: { baseURL: "https://images.example.test/v1" } }),
  );
  expect(await providers.test({ id: "google" })).toEqual({
    ok: false,
    error: "No key is saved for this provider",
  });
  expect(fake.calls).toHaveLength(1);
});

test("Provider tests are free calls and never repeat the key, even when the provider echoes it", async () => {
  const { root } = await household();
  const fake = fakeFetch((url) => {
    if (url.startsWith("https://generativelanguage.googleapis.com/"))
      return Response.json(
        { error: { message: `API key not valid: ${NEON_KEY}` } },
        { status: 400 },
      );
    return Response.json({ error: { message: "prompt is required" } }, { status: 400 });
  });
  const providers = new Providers({ root, fetch: fake.impl, now: () => 7 });
  const neon = await providers.test({ id: "google" });
  expect(neon).toEqual({ ok: false, error: "The provider answered 400: API key not valid: …" });
  expect(fake.calls[0].init.headers).toEqual({ "x-goog-api-key": NEON_KEY });
  expect(fake.calls[0].url).not.toContain(NEON_KEY);
  // The image provider refuses a request without a prompt once the key is right: nothing is generated.
  expect(await providers.test({ id: "aigateway" })).toEqual({ ok: true });
  expect(fake.calls[1].url).toBe("https://images.example.test/v1/images/generations");
  expect(fake.calls[1].init.headers).toEqual({
    Authorization: `Bearer ${IMAGE_KEY}`,
    "Content-Type": "application/json",
  });
  expect(fake.calls[1].init.body).toBe("{}");
  const list = providers.list();
  expect(list.providers.map((provider) => provider.lastTest)).toEqual([
    { ok: false, at: 7, error: "The provider answered 400: API key not valid: …" },
    { ok: true, at: 7 },
  ]);
  expect(JSON.stringify(list)).not.toContain(NEON_KEY);
  const wrong = new Providers({
    root,
    fetch: fakeFetch(() => Response.json({ error: { message: "Access denied" } }, { status: 401 }))
      .impl,
  });
  expect(await wrong.test({ id: "aigateway" })).toEqual({
    ok: false,
    error: "The provider answered 401: Access denied",
  });
  const down = new Providers({
    root,
    fetch: Object.assign(
      async (): Promise<Response> => {
        throw new Error(`connect failed for ${IMAGE_KEY}`);
      },
      { preconnect: () => {} },
    ),
  });
  const result = await down.test({ id: "aigateway" });
  expect(result.ok).toBe(false);
  expect(result.error).not.toContain(IMAGE_KEY);
});

// ---- Google ----------------------------------------------------------------------------------

const REDIRECT = "https://trustme.example.test/api/google/callback";
const ENDPOINTS = {
  authorize: "https://oauth.example.test/authorize",
  token: "https://oauth.example.test/token",
  revoke: "https://oauth.example.test/revoke",
  userinfo: "https://oauth.example.test/userinfo",
};
const SCOPES = [
  "openid",
  "email",
  "https://www.googleapis.com/auth/gmail.modify",
  "https://www.googleapis.com/auth/calendar.calendarlist.readonly",
  "https://www.googleapis.com/auth/calendar.events",
  "https://www.googleapis.com/auth/calendar.events.freebusy",
];

async function withGoogleClient(root: string) {
  await mkdir(join(root, "google"), { recursive: true });
  await writeFile(
    join(root, "google", "client.json"),
    JSON.stringify({
      clientId: "client.example.test",
      clientSecret: "client-secret-fixture",
      redirectUri: REDIRECT,
      endpoints: ENDPOINTS,
    }),
  );
}

function googleFake() {
  return fakeFetch((url) => {
    if (url === ENDPOINTS.token)
      return Response.json({
        access_token: "access-fixture",
        token_type: "Bearer",
        expires_in: 3600,
        refresh_token: "refresh-fixture",
        scope: SCOPES.join(" "),
      });
    if (url === ENDPOINTS.userinfo)
      return Response.json({ sub: "1", email: "sam@example.test", email_verified: true });
    if (url === ENDPOINTS.revoke) return new Response("{}", { status: 200 });
    return new Response("not found", { status: 404 });
  });
}

test("Google: without the host's OAuth client nobody connects, and the list shows no account", async () => {
  const { root, who } = await household();
  const google = new GoogleConnections({ root });
  expect(await google.list(who("sam"), [])).toEqual({ connection: null, usedBy: [] });
  expect(await refusal(() => google.connect(who("sam")))).toBe(
    "Google sign-in isn't set up on this Trustme host yet",
  );
});

test("Google: the consent answer connects the person who asked, once; a stranger's browser is refused", async () => {
  const { root, who } = await household();
  await withGoogleClient(root);
  const fake = googleFake();
  const google = new GoogleConnections({ root, fetch: fake.impl, now: () => 1_000 });
  const { url } = await google.connect(who("sam"));
  const consent = new URL(url);
  expect(consent.origin + consent.pathname).toBe(ENDPOINTS.authorize);
  expect(consent.searchParams.get("redirect_uri")).toBe(REDIRECT);
  const state = consent.searchParams.get("state")!;
  expect(google.isCallback("/api/google/callback")).toBe(true);
  expect(google.isCallback("/api/other")).toBe(false);
  const answer = new URL(`${REDIRECT}?state=${state}&code=code-fixture`);
  const stranger = await google.finish(who("alex"), answer);
  expect(stranger.status).toBe(403);
  expect(fake.calls).toHaveLength(0);
  const done = await google.finish(who("sam"), answer);
  expect(done.status).toBe(200);
  expect(await done.text()).toContain("sam@example.test is connected");
  expect(await mode(join(root, "google", "tokens", "sam.json"))).toBe(0o600);
  const uses = [{ directory: "/agents/mail", name: "Mail", gmail: true, calendar: false }];
  const listed = await google.list(who("sam"), uses);
  expect(listed).toEqual({
    connection: {
      email: "sam@example.test",
      services: ["gmail", "calendar"],
      connectedAt: 1_000,
      status: "connected",
    },
    usedBy: uses,
  });
  expect(JSON.stringify(listed)).not.toContain("refresh-fixture");
  expect(await google.list(who("alex"), [])).toEqual({ connection: null, usedBy: [] });
  // The state is spent.
  expect((await google.finish(who("sam"), answer)).status).toBe(400);
  expect(await google.disconnect(who("sam"))).toEqual({ ok: true, revoked: true });
  expect(fake.calls.at(-1)!.url).toBe(ENDPOINTS.revoke);
  expect(await google.list(who("sam"), [])).toEqual({ connection: null, usedBy: [] });
});

test("Google: an expired sign-in asks to reconnect; a disconnect Google can't hear still forgets the account here", async () => {
  const { root, who } = await household();
  await withGoogleClient(root);
  await mkdir(join(root, "google", "tokens"), { recursive: true });
  await writeFile(
    join(root, "google", "tokens", "sam.json"),
    JSON.stringify({
      email: "sam@example.test",
      refreshToken: "refresh-fixture",
      scopes: SCOPES.slice(0, 3),
      connectedAt: 1,
      refreshTokenExpiresAt: 500,
    }),
  );
  const unreachable = fakeFetch(() => new Response("down", { status: 503 }));
  const google = new GoogleConnections({ root, fetch: unreachable.impl, now: () => 1_000 });
  expect((await google.list(who("sam"), [])).connection).toEqual({
    email: "sam@example.test",
    services: ["gmail"],
    connectedAt: 1,
    status: "needs_reconnect",
  });
  expect(await google.disconnect(who("sam"))).toEqual({ ok: true, revoked: false });
  expect((await google.list(who("sam"), [])).connection).toBeNull();
});

// ---- the extension: routing, Archived agents, the consent answer on the tunnel host -----------

async function signer() {
  const keys = await crypto.subtle.generateKey(
    {
      name: "RSASSA-PKCS1-v1_5",
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: "SHA-256",
    },
    true,
    ["sign", "verify"],
  );
  const jwk = await crypto.subtle.exportKey("jwk", keys.publicKey);
  const certs = new AccessCerts(
    (team) => `https://${team}/certs`,
    Object.assign(async () => Response.json({ keys: [{ ...jwk, kid: "k1" }] }), {
      preconnect: () => {},
    }),
  );
  const sign = async (email: string) => {
    const now = Math.floor(Date.now() / 1000);
    const claims = { iss: `https://${TEAM}`, aud: [AUD], exp: now + 600, nbf: now - 60, email };
    const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
    const head = `${part({ alg: "RS256", kid: "k1" })}.${part(claims)}`;
    const signature = await crypto.subtle.sign(
      "RSASSA-PKCS1-v1_5",
      keys.privateKey,
      new TextEncoder().encode(head),
    );
    return `${head}.${Buffer.from(signature).toString("base64url")}`;
  };
  return { certs, sign };
}

async function started(root: string, certs?: AccessCerts) {
  const notes = join(root, "agents", "notes");
  await mkdir(notes, { recursive: true });
  await writeFile(
    join(root, "daemon", "agents.json"),
    JSON.stringify({
      agents: { [notes]: { owner: "sam", sharedWith: [], archived: true, archivedAt: 42 } },
    }),
  );
  await writeFile(
    join(root, "opencode", "config", "opencode", "trustme-agents.json"),
    JSON.stringify({
      agents: { [notes]: { name: "Notes", appearance: { glyph: "bot", color: "#336699" } } },
    }),
  );
  const extension = createTrustmeExtension({ root, ...(certs ? { certs } : {}) });
  const projects = {
    requestId: "",
    status: 200,
    headers: {},
    body: {
      encoding: "json" as const,
      data: {
        output: [
          {
            canonical: notes,
            name: "Notes",
            icon: { override: "data:image/png;base64,AAAA", color: "#336699" },
          },
        ],
      },
    },
    error: null,
  };
  await extension.start!({
    hoorseHome: join(root, "daemon"),
    serverId: "srv",
    daemonVersion: "0.0.0",
    e2eePublicKey: null,
    bridge: {
      async forward() {
        return { type: "opencode.call.response" as const, payload: projects };
      },
      publish() {},
      observeEvents: () => () => undefined,
    },
    logger: createLogger({ level: "silent" }),
    disconnect() {},
  });
  const rpc = async (principal: string, method: string, input: unknown = {}) => {
    const reply: { status: number; body: { output?: unknown; error?: string } } = JSON.parse(
      JSON.stringify(
        await extension.openCodeScope!(principal)!.answer!({
          type: "opencode.call.request",
          requestId: "r",
          method: "POST",
          path: `/api/rpc/opencode-improved/${method}`,
          body: { input },
        }),
      ),
    );
    return reply;
  };
  return { extension, rpc, notes };
}

test("the Settings RPCs answer each person about themselves; Archived agents carry their picture and time", async () => {
  const { root } = await household();
  const { rpc, notes } = await started(root);
  expect((await rpc("sam", "trustme.agents.archived")).body.output).toEqual({
    agents: [
      {
        directory: notes,
        name: "Notes",
        archivedAt: 42,
        icon: { override: "data:image/png;base64,AAAA", color: "#336699" },
      },
    ],
  });
  expect((await rpc("alex", "trustme.agents.archived")).body.output).toEqual({ agents: [] });
  const renamed = await rpc("sam", "trustme.people.update", { name: "Sam Rivera" });
  expect(renamed.body.output).toEqual({
    person: { id: "sam", name: "Sam Rivera", seesAll: false },
  });
  expect((await rpc("sam", "trustme.people.update", { name: "" })).body).toEqual({
    error: "Write a name",
  });
  const listed = await rpc("alex", "trustme.providers.list");
  expect(listed.status).toBe(200);
  expect(JSON.stringify(listed)).not.toContain(NEON_KEY);
  expect(
    (await rpc("alex", "trustme.provider.update", { id: "google", apiKey: NEW_KEY })).body.output,
  ).toEqual({
    provider: { id: "google", configured: true, needsKey: true, costsMoney: false },
  });
  expect((await rpc("alex", "trustme.google.list")).body.output).toEqual({
    connection: null,
    usedBy: [],
  });
  expect((await rpc("alex", "trustme.google.connect")).body).toEqual({
    error: "Google sign-in isn't set up on this Trustme host yet",
  });
});

test("Google's answer is taken on the tunnel host only for the household member who started it", async () => {
  const { root } = await household();
  await withGoogleClient(root);
  const { certs, sign } = await signer();
  const { extension, rpc } = await started(root, certs);
  const { url }: { url: string } = JSON.parse(
    JSON.stringify((await rpc("sam", "trustme.google.connect")).body.output),
  );
  const state = new URL(url).searchParams.get("state")!;
  const answer = `${REDIRECT}?state=${state}&error=access_denied`;
  const as = async (email?: string) =>
    (await extension.http!(
      new Request(
        answer,
        email ? { headers: { "cf-access-jwt-assertion": await sign(email) } } : {},
      ),
      true,
      "127.0.0.1",
    ))!;
  expect((await as()).status).toBe(403);
  expect((await as("alex@example.test")).status).toBe(403);
  const declined = await as("sam@example.test");
  expect(declined.status).toBe(400);
  expect(await declined.text()).toContain("Google sign-in was cancelled");
  // With no consent page in flight, the path is the daemon's again (the server answers /api/* on this host with 403).
  expect(await extension.http!(new Request(answer), true, "127.0.0.1")).toBeUndefined();
});

// ---- Calls in flight -------------------------------------------------------------------------

test("a call that changes something is in daemon/busy.json while it runs, for the pre-check; reads are not", async () => {
  const { root } = await household();
  const busy = join(root, "daemon", "busy.json");
  const seen: unknown[] = [];
  const realFetch = globalThis.fetch;
  // The image provider's free test is the one call here that waits on something outside: read the file then.
  globalThis.fetch = Object.assign(
    async (url: string | URL | Request) => {
      if (!urlOf(url).endsWith("/images/generations")) return new Response(null, { status: 404 });
      seen.push(await json(busy));
      return Response.json({ error: { message: "prompt is required" } }, { status: 400 });
    },
    { preconnect: () => {} },
  );
  let rpc: Awaited<ReturnType<typeof started>>["rpc"];
  try {
    rpc = (await started(root)).rpc;
    expect((await rpc("alex", "trustme.provider.test", { id: "aigateway" })).status).toBe(200);
  } finally {
    globalThis.fetch = realFetch;
  }
  expect(seen).toEqual([
    { pid: process.pid, calls: [{ method: "trustme.provider.test", since: expect.any(Number) }] },
  ]);
  expect(existsSync(busy)).toBe(false);
  // A read is not waited for: a restart during one loses nothing.
  const reads = new BusyCalls(root);
  await reads.run("trustme.agents.list", async () => expect(existsSync(busy)).toBe(false));
  await reads.run("trustme.agent.delete", async () => expect(existsSync(busy)).toBe(true));
  expect(existsSync(busy)).toBe(false);
});
