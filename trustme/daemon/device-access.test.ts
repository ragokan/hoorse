import { expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createLogger } from "../../packages/server/src/server/logger";
import {
  HAND_OFF_ASK_ATTRIBUTE,
  handOffScript,
} from "../../packages/app/src/trustme/connect/hand-off";
import { AccessCerts } from "./access";
import { ACCESS_BODY_MAX, ACCESS_SIGN_IN_PATH } from "./device-access";
import { createTrustmeExtension } from "./extension";

const HOST = "trustme.example.test";
const TEAM = "household.cloudflareaccess.com";
const STATE = "s".repeat(22) + "_state-1";
const ORIGIN = `https://${HOST}`;
/** The hand-off the app injects in its sign-in web view (sign-in.tsx). */
const APP_HAND_OFF = handOffScript(ORIGIN, ACCESS_SIGN_IN_PATH, "trustme.access");

/** The status line of a page this daemon served, as a web view's DOM reads it: its text and the ask it carries. */
function statusOf(html: string) {
  const line = /<p id="status"([^>]*)>([^<]*)<\/p>/.exec(html)!;
  const ask = new RegExp(`${HAND_OFF_ASK_ATTRIBUTE}="([^"]*)"`).exec(line[1])?.[1];
  const unescape = (text: string) =>
    text.replace(/&#(\d+);/g, (_, code: string) => String.fromCharCode(Number(code)));
  return {
    textContent: unescape(line[2]),
    getAttribute: (name: string) =>
      name === HAND_OFF_ASK_ATTRIBUTE && ask !== undefined ? unescape(ask) : null,
  };
}

type Fetcher = (path: string, init: RequestInit) => Promise<unknown>;
interface Timers {
  set: (callback: () => void, ms: number) => unknown;
  clear: (id: unknown) => void;
}

/** Runs the app's hand-off as the web view does once a page has loaded: at `url`, in `html`, with the app's bridge recording. */
function runHandOff(
  url: string,
  html: string,
  fetcher: Fetcher,
  window: Record<string, unknown> = {},
  timers?: Timers,
) {
  const handed: Record<string, string>[] = [];
  const status = statusOf(html);
  window.nsh = { postMessage: (message: string) => handed.push(JSON.parse(message)) };
  // oxlint-disable-next-line typescript/no-implied-eval -- the test runs the page's script the way the web view does
  const run = new Function(
    "window",
    "document",
    "location",
    "fetch",
    "setTimeout",
    "clearTimeout",
    `return ${APP_HAND_OFF}`,
  );
  const document = { getElementById: (id: string) => (id === "status" ? status : null) };
  const done: Promise<void> = run(
    window,
    document,
    new URL(url),
    fetcher,
    timers?.set ?? setTimeout,
    timers?.clear ?? clearTimeout,
  );
  return { handed, status, done };
}
async function household() {
  const root = await mkdtemp(join(tmpdir(), "trustme-device-access-"));
  await mkdir(join(root, "daemon"), { recursive: true });
  await writeFile(
    join(root, "daemon", "people.json"),
    JSON.stringify({
      access: { team: TEAM, aud: ["aud"] },
      local: "alex",
      people: [
        { id: "alex", name: "Alex", email: "alex@example.test" },
        { id: "sam", name: "Sam", email: "sam@example.test" },
      ],
    }),
  );
  await writeFile(join(root, "daemon", "agents.json"), JSON.stringify({ agents: {} }));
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
    const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
    const now = Math.floor(Date.now() / 1000);
    const head = `${part({ alg: "RS256", kid: "k1" })}.${part({ iss: `https://${TEAM}`, aud: ["aud"], exp: now + 3600, nbf: now - 10, email })}`;
    const signature = await crypto.subtle.sign(
      "RSASSA-PKCS1-v1_5",
      keys.privateKey,
      new TextEncoder().encode(head),
    );
    return `${head}.${Buffer.from(signature).toString("base64url")}`;
  };
  const extension = createTrustmeExtension({ root, certs });
  await extension.start!({
    hoorseHome: join(root, "daemon"),
    serverId: "srv",
    daemonVersion: "0.0.0",
    e2eePublicKey: null,
    bridge: {
      async forward() {
        return {
          type: "opencode.call.response" as const,
          payload: {
            requestId: "",
            status: 404,
            headers: {},
            body: { encoding: "empty" as const },
            error: null,
          },
        };
      },
      publish() {},
      observeEvents() {
        return () => {};
      },
    },
    logger: createLogger({ level: "silent" }),
    disconnect() {},
  });
  const devicesOf = async (principalId: string) => {
    const reply: {
      body: { output: { devices: { name: string; platform: string; current: boolean }[] } };
    } = JSON.parse(
      JSON.stringify(
        await extension.openCodeScope!(principalId)!.answer!({
          type: "opencode.call.request",
          requestId: "r",
          method: "POST",
          path: "/api/rpc/opencode-improved/trustme.devices.list",
          body: { input: {} },
        }),
      ),
    );
    return reply.body.output.devices;
  };
  // As cloudflared hands a request to the daemon: plain HTTP to loopback, the tunnel's host name, Access's assertion.
  const call = (
    init: {
      path?: string;
      method?: string;
      jwt?: string;
      headers?: Record<string, string>;
      body?: unknown;
    },
    encryptedHost = true,
  ) => {
    const headers: Record<string, string> = {
      host: HOST,
      ...(init.jwt ? { "cf-access-jwt-assertion": init.jwt } : {}),
      ...init.headers,
    };
    let body: string | undefined;
    if (typeof init.body === "string") body = init.body;
    else if (init.body !== undefined) body = JSON.stringify(init.body);
    return extension.http!(
      new Request(`http://${HOST}${init.path ?? ACCESS_SIGN_IN_PATH}`, {
        method: init.method ?? "GET",
        headers,
        body,
      }),
      encryptedHost,
      "127.0.0.1",
    );
  };
  const post = (jwt: string | undefined, body: unknown, headers: Record<string, string> = {}) =>
    call({
      method: "POST",
      jwt,
      body,
      headers: {
        "content-type": "application/json",
        origin: `https://${HOST}`,
        "sec-fetch-site": "same-origin",
        ...headers,
      },
    });
  return { root, extension, sign, call, post, devicesOf };
}

test("GET: the page that finishes a sign-in, for a household identity only", async () => {
  const h = await household();
  try {
    const sam = await h.sign("sam@example.test");
    const ok = (await h.call({
      path: `${ACCESS_SIGN_IN_PATH}?state=${STATE}&name=Mac&platform=macos`,
      jwt: sam,
    }))!;
    expect(ok.status).toBe(200);
    // no-transform keeps Cloudflare's Rocket Loader off the page: it rewrote the script into one the CSP refused, and the
    // sign-in sat on "Signing in as …" for good.
    expect(ok.headers.get("cache-control")).toBe("no-store, no-transform");
    const csp = ok.headers.get("content-security-policy")!;
    expect(csp).toMatch(/script-src 'nonce-[A-Za-z0-9+/=]+'/);
    expect(csp).toContain("connect-src 'self'");
    expect(csp).toContain("frame-ancestors 'none'");
    const html = await ok.text();
    expect(html).toContain("Signing in as Sam");
    expect(html).toContain("window.nsh");
    // The POST can't hang the page: after 15 s it hands the app an error instead.
    expect(html).toContain("setTimeout(() => abort.abort(), 15000)");
    expect(html).toContain("Trustme took too long to answer. Try again.");
    expect(html).toContain(JSON.stringify(STATE));
    // No Access identity, a stranger, or a state that is not one: no page.
    expect((await h.call({ path: `${ACCESS_SIGN_IN_PATH}?state=${STATE}` }))!.status).toBe(403);
    const stranger = await h.sign("stranger@example.test");
    expect(
      (await h.call({ path: `${ACCESS_SIGN_IN_PATH}?state=${STATE}`, jwt: stranger }))!.status,
    ).toBe(403);
    expect((await h.call({ path: `${ACCESS_SIGN_IN_PATH}?state=short`, jwt: sam }))!.status).toBe(
      400,
    );
    // A value from the URL can't close the script element.
    const sneaky = await (await h.call({
      path: `${ACCESS_SIGN_IN_PATH}?state=${STATE}&name=${encodeURIComponent("</script><b>")}`,
      jwt: sam,
    }))!.text();
    expect(sneaky).not.toContain("</script><b>");
    // Only on the tunnel host, where Access stands in front: the tailnet address doesn't serve it.
    expect(
      await h.call({ path: `${ACCESS_SIGN_IN_PATH}?state=${STATE}`, jwt: sam }, false),
    ).toBeUndefined();
  } finally {
    await h.extension.stop!();
    await rm(h.root, { recursive: true, force: true });
  }
});

test("the page's script hands the app an error when its POST never answers, instead of waiting for good", async () => {
  const h = await household();
  try {
    const sam = await h.sign("sam@example.test");
    const html = await (await h.call({
      path: `${ACCESS_SIGN_IN_PATH}?state=${STATE}&name=Mac&platform=macos`,
      jwt: sam,
    }))!.text();
    const script = /<script nonce="[^"]+">([\s\S]*)<\/script>/.exec(html)![1];
    // The page as a web view runs it: a POST that hangs until aborted, timers held here, the app's bridge recording.
    const handed: Record<string, unknown>[] = [];
    const timers: { run: () => void; ms: number }[] = [];
    const status = { textContent: "" };
    const pending = (_url: string, init: { signal?: AbortSignal }) =>
      new Promise((_resolve, reject) =>
        init.signal?.addEventListener("abort", () => reject(new Error("aborted"))),
      );
    // oxlint-disable-next-line typescript/no-implied-eval -- the test runs the page's script the way the web view does
    const run = new Function(
      "window",
      "document",
      "fetch",
      "setTimeout",
      "clearTimeout",
      `return ${script}`,
    );
    const done: Promise<void> = run(
      { nsh: { postMessage: (message: string) => handed.push(JSON.parse(message)) } },
      { getElementById: () => status },
      pending,
      (callback: () => void, ms: number) => timers.push({ run: callback, ms }),
      () => {},
    );
    await Bun.sleep(10);
    expect(handed).toEqual([]);
    expect(timers.map((timer) => timer.ms)).toEqual([15_000]);
    timers[0].run();
    await done;
    expect(handed).toEqual([
      {
        type: "trustme.access",
        state: STATE,
        error: "Trustme took too long to answer. Try again.",
      },
    ]);
    expect(status.textContent).toBe("Trustme took too long to answer. Try again.");
  } finally {
    await h.extension.stop!();
    await rm(h.root, { recursive: true, force: true });
  }
});

test("GET ?handoff=app: the page carries the ask for the app's own hand-off, and no script an edge proxy could rewrite", async () => {
  const h = await household();
  try {
    const sam = await h.sign("sam@example.test");
    const name = 'Mac "x" </p><b>';
    const reply = (await h.call({
      path: `${ACCESS_SIGN_IN_PATH}?state=${STATE}&name=${encodeURIComponent(name)}&platform=macos&handoff=app`,
      jwt: sam,
    }))!;
    expect(reply.status).toBe(200);
    expect(reply.headers.get("cache-control")).toBe("no-store, no-transform");
    expect(reply.headers.get("content-security-policy")).toMatch(
      /script-src 'nonce-[A-Za-z0-9+/=]+'/,
    );
    const html = await reply.text();
    expect(html).not.toContain("<script");
    expect(html).not.toContain("<b>");
    const status = statusOf(html);
    expect(status.textContent).toBe("Signing in as Sam…");
    expect(JSON.parse(status.getAttribute(HAND_OFF_ASK_ATTRIBUTE)!)).toEqual({
      state: STATE,
      name,
      platform: "macos",
      renew: false,
    });
    const renew = await (await h.call({
      path: `${ACCESS_SIGN_IN_PATH}?state=${STATE}&renew=1&handoff=app`,
      jwt: sam,
    }))!.text();
    expect(JSON.parse(statusOf(renew).getAttribute(HAND_OFF_ASK_ATTRIBUTE)!)).toEqual({
      state: STATE,
      name: "",
      platform: "",
      renew: true,
    });
    // Without Access, or for a stranger, no ask either.
    expect(
      (await h.call({ path: `${ACCESS_SIGN_IN_PATH}?state=${STATE}&handoff=app` }))!.status,
    ).toBe(403);
    const stranger = await (await h.call({
      path: `${ACCESS_SIGN_IN_PATH}?state=${STATE}&handoff=app`,
      jwt: await h.sign("stranger@example.test"),
    }))!.text();
    expect(stranger).not.toContain(HAND_OFF_ASK_ATTRIBUTE);
  } finally {
    await h.extension.stop!();
    await rm(h.root, { recursive: true, force: true });
  }
});

test("the app's hand-off posts the page's ask once and hands over the device token; a page with its own script, or another page, it leaves alone", async () => {
  const h = await household();
  try {
    const sam = await h.sign("sam@example.test");
    const url = (handOff: boolean) =>
      `${ORIGIN}${ACCESS_SIGN_IN_PATH}?state=${STATE}&name=Mac&platform=macos${handOff ? "&handoff=app" : ""}`;
    const pageOf = async (handOff: boolean) =>
      (await h.call({ path: url(handOff).slice(ORIGIN.length), jwt: sam }))!.text();
    const posted: string[] = [];
    const fetcher: Fetcher = async (path, init) => {
      posted.push(`${init.method} ${path}`);
      return (await h.post(sam, init.body))!;
    };
    const page = await pageOf(true);
    const window: Record<string, unknown> = {};
    const first = runHandOff(url(true), page, fetcher, window);
    await first.done;
    expect(posted).toEqual([`POST ${ACCESS_SIGN_IN_PATH}`]);
    expect(first.handed).toEqual([
      {
        type: "trustme.access",
        state: STATE,
        person: "sam",
        accessToken: sam,
        token: expect.any(String),
      },
    ]);
    expect(first.status.textContent).toBe("Signed in. Opening Trustme…");
    const admitted = h.extension.admitPassword!(first.handed[0].token);
    expect(await h.devicesOf(admitted!.principalId)).toEqual([
      expect.objectContaining({ name: "Mac", platform: "macos", current: true }),
    ]);
    // Android can report the same page loaded twice: the second run posts nothing.
    const again = runHandOff(url(true), page, fetcher, window);
    await again.done;
    expect(again.handed).toEqual([]);
    // A daemon from before sends its own script and no ask: that script signs in, and the app's posts nothing.
    const before = runHandOff(url(false), await pageOf(false), fetcher);
    await before.done;
    expect(before.handed).toEqual([]);
    // Access's and Google's pages, and the server's other pages, are left alone.
    for (const elsewhere of [
      "https://household.cloudflareaccess.com/cdn-cgi/access/login/trustme.example.test",
      "https://accounts.google.com/v3/signin/identifier",
      `${ORIGIN}/`,
    ]) {
      const off = runHandOff(elsewhere, page, fetcher);
      await off.done;
      expect(off.handed).toEqual([]);
    }
    expect(posted).toHaveLength(1);
    expect(await h.devicesOf(admitted!.principalId)).toHaveLength(1);
    // The server's refusal reaches the app as the page shows it.
    const refused = runHandOff(
      url(true),
      page,
      async (_path, init) => (await h.post(await h.sign("stranger@example.test"), init.body))!,
    );
    await refused.done;
    expect(refused.handed).toEqual([
      { type: "trustme.access", state: STATE, error: "This account is not part of this Trustme" },
    ]);
    expect(refused.status.textContent).toBe("This account is not part of this Trustme");
  } finally {
    await h.extension.stop!();
    await rm(h.root, { recursive: true, force: true });
  }
});

test("the app's hand-off hands the app an error when its POST never answers, instead of waiting for good", async () => {
  const h = await household();
  try {
    const sam = await h.sign("sam@example.test");
    const path = `${ACCESS_SIGN_IN_PATH}?state=${STATE}&name=Mac&platform=macos&handoff=app`;
    const page = await (await h.call({ path, jwt: sam }))!.text();
    const timers: { run: () => void; ms: number }[] = [];
    const pending: Fetcher = (_path, init) =>
      new Promise((_resolve, reject) =>
        init.signal?.addEventListener("abort", () => reject(new Error("aborted"))),
      );
    const run = runHandOff(
      `${ORIGIN}${path}`,
      page,
      pending,
      {},
      { set: (callback, ms) => timers.push({ run: callback, ms }), clear: () => {} },
    );
    await Bun.sleep(10);
    expect(run.handed).toEqual([]);
    expect(timers.map((timer) => timer.ms)).toEqual([15_000]);
    timers[0].run();
    await run.done;
    expect(run.handed).toEqual([
      {
        type: "trustme.access",
        state: STATE,
        error: "Trustme took too long to answer. Try again.",
      },
    ]);
    expect(run.status.textContent).toBe("Trustme took too long to answer. Try again.");
  } finally {
    await h.extension.stop!();
    await rm(h.root, { recursive: true, force: true });
  }
});
test("POST: an Access sign-in gets a device token for that person, with the request's own Access token", async () => {
  const h = await household();
  try {
    const sam = await h.sign("sam@example.test");
    const reply = (await h.post(sam, { state: STATE, name: "Mac", platform: "macos" }))!;
    expect(reply.status).toBe(200);
    expect(reply.headers.get("cache-control")).toBe("no-store, no-transform");
    const body: {
      state: string;
      person: string;
      accessToken: string;
      token: string;
    } = await reply.json();
    expect({ state: body.state, person: body.person, accessToken: body.accessToken }).toEqual({
      state: STATE,
      person: "sam",
      accessToken: sam,
    });
    expect(body.token.length).toBeGreaterThanOrEqual(32);
    // The token is a device of Sam's, as one a code would give.
    const admitted = h.extension.admitPassword!(body.token);
    expect(admitted?.principalId).toMatch(/^device:/);
    expect(await h.devicesOf(admitted!.principalId)).toEqual([
      expect.objectContaining({ name: "Mac", platform: "macos", current: true }),
    ]);
    expect(await h.devicesOf("alex")).toEqual([]);
    // Renewing only answers the Access token: no new device.
    const renewed: Record<string, unknown> = await (await h.post(sam, {
      state: STATE,
      renew: true,
    }))!.json();
    expect(renewed).toEqual({ state: STATE, person: "sam", accessToken: sam });
    expect(await h.devicesOf(admitted!.principalId)).toHaveLength(1);
  } finally {
    await h.extension.stop!();
    await rm(h.root, { recursive: true, force: true });
  }
});

test("POST: refused without Access, for a stranger, from another origin, as a form, too large, or without a state", async () => {
  const h = await household();
  try {
    const sam = await h.sign("sam@example.test");
    const ask = { state: STATE, name: "Phone", platform: "android" };
    const status = async (reply: Promise<Response | undefined>) => (await reply)!.status;
    expect(await status(h.post(undefined, ask))).toBe(403);
    expect(await status(h.post(await h.sign("stranger@example.test"), ask))).toBe(403);
    // A page elsewhere (or a sandboxed frame, Origin: null) can't mint a token with the person's session.
    expect(await status(h.post(sam, ask, { origin: "https://elsewhere.example.test" }))).toBe(403);
    expect(await status(h.post(sam, ask, { origin: "null" }))).toBe(403);
    expect(await status(h.post(sam, ask, { "sec-fetch-site": "cross-site" }))).toBe(403);
    expect(
      await status(h.post(sam, ask, { "content-type": "application/x-www-form-urlencoded" })),
    ).toBe(415);
    expect(await status(h.post(sam, "x".repeat(ACCESS_BODY_MAX + 1)))).toBe(413);
    expect(await status(h.post(sam, "{"))).toBe(400);
    expect(await status(h.post(sam, { name: "Phone" }))).toBe(400);
    expect(await status(h.call({ method: "PUT", jwt: sam }))).toBe(405);
    expect(await h.devicesOf("sam")).toEqual([]);
  } finally {
    await h.extension.stop!();
    await rm(h.root, { recursive: true, force: true });
  }
});
