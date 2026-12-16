import { expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DaemonExtensionContext } from "../../packages/server/src/server/extension";
import { AccessCerts } from "./access";
import { ACCESS_BODY_MAX, ACCESS_SIGN_IN_PATH } from "./device-access";
import { createTrustmeExtension } from "./extension";

const HOST = "trustme.example.test";
const TEAM = "household.cloudflareaccess.com";
const STATE = "s".repeat(22) + "_state-1";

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
    { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
    true,
    ["sign", "verify"],
  );
  const jwk = await crypto.subtle.exportKey("jwk", keys.publicKey);
  const certs = new AccessCerts(
    (team) => `https://${team}/certs`,
    (async () => Response.json({ keys: [{ ...jwk, kid: "k1" }] })) as unknown as typeof fetch,
  );
  const sign = async (email: string) => {
    const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
    const now = Math.floor(Date.now() / 1000);
    const head = `${part({ alg: "RS256", kid: "k1" })}.${part({ iss: `https://${TEAM}`, aud: ["aud"], exp: now + 3600, nbf: now - 10, email })}`;
    const signature = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", keys.privateKey, new TextEncoder().encode(head));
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
        return { payload: { requestId: "", status: 404, headers: {}, body: { encoding: "empty" }, error: null } };
      },
      publish() {},
      observeEvents() {
        return () => {};
      },
    } as unknown as DaemonExtensionContext["bridge"],
    logger: { warn() {}, info() {} } as unknown as DaemonExtensionContext["logger"],
    disconnect() {},
  });
  const devicesOf = async (principalId: string) =>
    (
      (await extension.openCodeScope!(principalId)!.answer!({
        type: "opencode.call.request",
        requestId: "r",
        method: "POST",
        path: "/api/rpc/opencode-improved/trustme.devices.list",
        body: { input: {} },
      })) as { body: { output: { devices: { name: string; platform: string; current: boolean }[] } } }
    ).body.output.devices;
  // As cloudflared hands a request to the daemon: plain HTTP to loopback, the tunnel's host name, Access's assertion.
  const call = (init: { path?: string; method?: string; jwt?: string; headers?: Record<string, string>; body?: unknown }, encryptedHost = true) => {
    const headers: Record<string, string> = { host: HOST, ...(init.jwt ? { "cf-access-jwt-assertion": init.jwt } : {}), ...init.headers };
    let body: string | undefined;
    if (typeof init.body === "string") body = init.body;
    else if (init.body !== undefined) body = JSON.stringify(init.body);
    return extension.http!(
      new Request(`http://${HOST}${init.path ?? ACCESS_SIGN_IN_PATH}`, { method: init.method ?? "GET", headers, body }),
      encryptedHost,
      "127.0.0.1",
    ) as Promise<Response | undefined>;
  };
  const post = (jwt: string | undefined, body: unknown, headers: Record<string, string> = {}) =>
    call({
      method: "POST",
      jwt,
      body,
      headers: { "content-type": "application/json", origin: `https://${HOST}`, "sec-fetch-site": "same-origin", ...headers },
    });
  return { root, extension, sign, call, post, devicesOf };
}

test("GET: the page that finishes a sign-in, for a household identity only", async () => {
  const h = await household();
  try {
    const sam = await h.sign("sam@example.test");
    const ok = (await h.call({ path: `${ACCESS_SIGN_IN_PATH}?state=${STATE}&name=Mac&platform=macos`, jwt: sam }))!;
    expect(ok.status).toBe(200);
    expect(ok.headers.get("cache-control")).toBe("no-store");
    const csp = ok.headers.get("content-security-policy")!;
    expect(csp).toMatch(/script-src 'nonce-[A-Za-z0-9+/=]+'/);
    expect(csp).toContain("connect-src 'self'");
    expect(csp).toContain("frame-ancestors 'none'");
    const html = await ok.text();
    expect(html).toContain("Signing in as Sam");
    expect(html).toContain("window.nsh");
    expect(html).toContain(JSON.stringify(STATE));
    // No Access identity, a stranger, or a state that is not one: no page.
    expect((await h.call({ path: `${ACCESS_SIGN_IN_PATH}?state=${STATE}` }))!.status).toBe(403);
    const stranger = await h.sign("stranger@example.test");
    expect((await h.call({ path: `${ACCESS_SIGN_IN_PATH}?state=${STATE}`, jwt: stranger }))!.status).toBe(403);
    expect((await h.call({ path: `${ACCESS_SIGN_IN_PATH}?state=short`, jwt: sam }))!.status).toBe(400);
    // A value from the URL can't close the script element.
    const sneaky = await (await h.call({ path: `${ACCESS_SIGN_IN_PATH}?state=${STATE}&name=${encodeURIComponent("</script><b>")}`, jwt: sam }))!.text();
    expect(sneaky).not.toContain("</script><b>");
    // Only on the tunnel host, where Access stands in front: the tailnet address doesn't serve it.
    expect(await h.call({ path: `${ACCESS_SIGN_IN_PATH}?state=${STATE}`, jwt: sam }, false)).toBeUndefined();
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
    expect(reply.headers.get("cache-control")).toBe("no-store");
    const body = (await reply.json()) as { state: string; person: string; accessToken: string; token: string };
    expect({ state: body.state, person: body.person, accessToken: body.accessToken }).toEqual({ state: STATE, person: "sam", accessToken: sam });
    expect(body.token.length).toBeGreaterThanOrEqual(32);
    // The token is a device of Sam's, as one a code would give.
    const admitted = h.extension.admitPassword!(body.token);
    expect(admitted?.principalId).toMatch(/^device:/);
    expect(await h.devicesOf(admitted!.principalId)).toEqual([expect.objectContaining({ name: "Mac", platform: "macos", current: true })]);
    expect(await h.devicesOf("alex")).toEqual([]);
    // Renewing only answers the Access token: no new device.
    const renewed = (await (await h.post(sam, { state: STATE, renew: true }))!.json()) as Record<string, unknown>;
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
    expect(await status(h.post(sam, ask, { "content-type": "application/x-www-form-urlencoded" }))).toBe(415);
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