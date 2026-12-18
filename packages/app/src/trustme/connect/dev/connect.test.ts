// Trustme's connection logic: the built-in host from the build's server, signing in through Access, the device RPCs' parsing,
// and the Devices page's formatting.
//   nsh test -j 1 src/trustme/connect/dev/connect.test.ts
import { describe, expect, test } from "nsh/test";
import type { OpenCodeApi } from "../../../core";
import { planHostRoutes } from "../../../core/hosts/routes";
import type { E2eePrimitives } from "../../../core/client/e2ee";
import {
  ACCESS_SIGN_IN_PATH,
  ACCESS_TOKEN_HEADER,
  accessOrigin,
  accessRoute,
  accessRouteHeaders,
  accessSignInUrl,
  accessStanding,
  accessTokenEmail,
  accessTokenExpiry,
  accessTokenOf,
  browserUserAgent,
  googleRefusedSignIn,
  newSignInState,
  readAccessReply,
  renewalRefusal,
  SIGN_IN_HOSTS,
  signInHosts,
} from "../access";
import { accessStandingHint, deviceDetail } from "../devices";
import { builtInHostOf, DEVICE_WS_PATH, TRUSTME_HOST_ID, usableServer } from "../host";
import { listDevices, parseDevice, revokeDevice } from "../rpc";
import { buildServer } from "../server";
import type { TrustmeServer } from "../types";

const KEY = "A".repeat(43);
const SERVER: TrustmeServer = {
  serverId: "srv_example",
  e2eePublicKey: KEY,
  routes: [
    { endpoint: "trustme.example.test:443", useTls: true },
    { endpoint: "100.64.0.9:3739", useTls: false },
  ],
};

describe("the build's server", () => {
  test("the committed build names no server: a build made without one says so", () => {
    expect(usableServer(buildServer)).toBeNull();
    expect(builtInHostOf(buildServer)).toBeNull();
  });

  test("is the one host, id trustme, every address encrypted to the pinned key at the device socket", () => {
    const host = builtInHostOf(SERVER)!;
    expect(host).toMatchObject({ id: TRUSTME_HOST_ID, label: "Trustme", serverId: "srv_example" });
    expect(host.routes.map((route) => [route.endpoint, route.useTls, route.e2eePublicKey, route.path])).toEqual([
      ["trustme.example.test:443", true, KEY, DEVICE_WS_PATH],
      ["100.64.0.9:3739", false, KEY, DEVICE_WS_PATH],
    ]);
    const plan = planHostRoutes({ routes: host.routes }, { e2eePrimitives: {} as E2eePrimitives, encrypt: ((socket: unknown) => socket) as never });
    expect(plan.routes.map((route) => route.url)).toEqual([
      "wss://trustme.example.test/trustme/device/ws",
      "ws://100.64.0.9:3739/trustme/device/ws",
    ]);
  });

  test("a server without a key, id or address is no server", () => {
    expect(usableServer({ ...SERVER, serverId: "" })).toBeNull();
    expect(usableServer({ ...SERVER, e2eePublicKey: "" })).toBeNull();
    expect(usableServer({ ...SERVER, routes: [] })).toBeNull();
    expect(builtInHostOf({ ...SERVER, e2eePublicKey: "not a key" })).toBeNull();
  });
});
describe("signing in through Access", () => {
  const route = accessRoute(SERVER)!;
  const origin = "https://trustme.example.test";
  const STATE = "f".repeat(64);
  const page = `${origin}${ACCESS_SIGN_IN_PATH}?state=${STATE}`;
  const reply = (message: Record<string, unknown>) => JSON.stringify({ type: "trustme.access", state: STATE, ...message });

  test("the page is the server's TLS address behind Access, with the state, this device, the app's own hand-off and renew when asked", () => {
    expect(route).toEqual({ endpoint: "trustme.example.test:443", useTls: true });
    expect(accessOrigin(route)).toBe(origin);
    expect(accessOrigin({ endpoint: "trustme.example.test:8443", useTls: true })).toBe("https://trustme.example.test:8443");
    expect(accessSignInUrl(route, { state: STATE, name: "Mac", platform: "macos" })).toBe(`${page}&name=Mac&platform=macos&handoff=app`);
    expect(accessSignInUrl(route, { state: STATE, name: "iPhone or iPad", platform: "ios", renew: true })).toBe(
      `${page}&name=iPhone+or+iPad&platform=ios&handoff=app&renew=1`,
    );
    expect(accessRoute({ ...SERVER, routes: [{ endpoint: "100.64.0.9:3739", useTls: false }] })).toBeNull();
    expect(signInHosts(route)).toEqual(["trustme.example.test", ...SIGN_IN_HOSTS]);
    expect(newSignInState()).toMatch(/^[0-9a-f]{64}$/);
    expect(newSignInState()).not.toBe(newSignInState());
  });

  test("takes the server page's answer to this sign-in and nothing else", () => {
    const signedIn = { token: "tok", accessToken: "jwt", person: "alex" };
    expect(readAccessReply(reply(signedIn), STATE, page, origin)).toEqual(signedIn);
    // Renewing: no token, only the Access token.
    expect(readAccessReply(reply({ accessToken: "jwt", person: "alex" }), STATE, page, origin)).toEqual({ accessToken: "jwt", person: "alex" });
    expect(readAccessReply(reply({ error: "This account is not part of this Trustme" }), STATE, page, origin)).toEqual({
      error: "This account is not part of this Trustme",
    });
    // Another sign-in's state, another page (Access's, Google's, a look-alike host), or not the page's message.
    expect(readAccessReply(reply({ ...signedIn, state: "other" }), STATE, page, origin)).toBeNull();
    for (const elsewhere of [null, "https://accounts.google.com/signin", "https://trustme.example.test.example.org/x", "http://trustme.example.test/x"])
      expect([elsewhere, readAccessReply(reply(signedIn), STATE, elsewhere, origin)]).toEqual([elsewhere, null]);
    expect(readAccessReply("not json", STATE, page, origin)).toBeNull();
    expect(readAccessReply(JSON.stringify({ ...signedIn, state: STATE, type: "other" }), STATE, page, origin)).toBeNull();
    expect(readAccessReply(reply({ token: "tok", person: "alex" }), STATE, page, origin)).toBeNull();
    expect(readAccessReply(reply({ ...signedIn, token: "" }), STATE, page, origin)).toBeNull();
  });

  test("the Access token goes on the TLS addresses only", () => {
    const host = builtInHostOf(SERVER)!;
    expect(accessRouteHeaders(host, "jwt")).toEqual({ "e2ee:trustme.example.test:443": { [ACCESS_TOKEN_HEADER]: "jwt" } });
  });

  test("knows Google's pages that refuse to sign the person in here, and no others", () => {
    for (const refused of [
      "https://accounts.google.com/v3/signin/rejected?continue=x",
      "https://accounts.google.com/signin/rejected?rrk=46&hl=en",
      "https://accounts.google.com/signin/v2/deniedsigninrejected?flowName=GlifWebSignIn",
      "https://accounts.google.com/o/oauth2/v2/auth/deniedsigninrejected",
      "https://accounts.google.com/signin/oauth/error?authError=example",
      "https://accounts.google.com/signin/oauth/error/v2?authError=x",
    ])
      expect([refused, googleRefusedSignIn(refused)]).toEqual([refused, true]);
    for (const fine of [
      "https://accounts.google.com/v3/signin/identifier?flowName=GlifWebSignIn",
      "https://accounts.google.com/o/oauth2/v2/auth?client_id=x",
      "https://accounts.google.com/v3/signin/rejectedness",
      "https://accounts.google.com.example.org/v3/signin/rejected",
      "https://household.cloudflareaccess.com/cdn-cgi/access/login/trustme.example.test",
      `${page}&name=Mac`,
      "not a url",
    ])
      expect([fine, googleRefusedSignIn(fine)]).toEqual([fine, false]);
  });

  test("as the platform's own browser, which Google signs in", () => {
    expect(browserUserAgent("android")).toMatch(/^Mozilla\/5\.0 \(Linux; Android .*Chrome\/\d+.* Mobile Safari\/537\.36$/);
    expect(browserUserAgent("ios")).toMatch(/iPhone.*Version\/\d+.*Mobile\/\w+ Safari/);
    expect(browserUserAgent("macos")).toMatch(/Macintosh.*Version\/\d+.* Safari/);
    expect(browserUserAgent("web")).toBeUndefined();
  });
});

function fakeApi(reply: (method: string, input: unknown) => unknown): { api: OpenCodeApi; calls: [string, unknown][] } {
  const calls: [string, unknown][] = [];
  const api = {
    rpc: async (method: string, input: unknown) => {
      calls.push([method, input]);
      return reply(method, input);
    },
  } as unknown as OpenCodeApi;
  return { api, calls };
}

describe("the device RPCs", () => {
  const device = { id: "dev_1", name: "Android", platform: "android", createdAt: 1_000, lastSeenAt: 2_000, current: true };
  const other = { id: "dev_2", name: "Mac", platform: "macos", createdAt: 5, current: false };

  test("lists devices, dropping rows the contract doesn't allow", async () => {
    const { api, calls } = fakeApi(() => ({ payload: { devices: [device, other, { id: "" }, null] } }));
    expect(await listDevices(api)).toEqual([device, other]);
    expect(calls).toEqual([["trustme.devices.list", {}]]);
    await expect(listDevices(fakeApi(() => ({ payload: {} })).api)).rejects.toThrow("unexpected device list");
    expect(parseDevice({ ...device, createdAt: "yesterday" })).toBeNull();
  });

  test("revokes a device by id", async () => {
    const { api, calls } = fakeApi(() => ({ ok: true }));
    await revokeDevice(api, "dev_2");
    expect(calls).toEqual([["trustme.devices.revoke", { id: "dev_2" }]]);
    await expect(revokeDevice(fakeApi(() => ({ ok: false })).api, "x")).rejects.toThrow("could not remove");
  });
});

describe("the Devices page's words", () => {
  test("a device reads as its platform, when it was added and when it was last seen", () => {
    const now = 10 * 60_000;
    expect(deviceDetail({ id: "a", name: "Android", platform: "android", createdAt: 0, lastSeenAt: now - 5 * 60_000, current: true }, now)).toBe(
      "Android · added 10m ago · last seen 5m ago",
    );
    expect(deviceDetail({ id: "b", name: "Mac", platform: "macos", createdAt: now, current: false }, now)).toBe("Mac · added just now");
  });
});


const base64url = (text: string) => btoa(text).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const jwt = (claims: Record<string, unknown>) => `${base64url('{"alg":"RS256"}')}.${base64url(JSON.stringify(claims))}.signature`;
const DAY = 86_400_000;

describe("the Access sign-in's end", () => {
  test("reads when the Access token ends and whom it is for; a token that isn't a JWT says neither", () => {
    expect(accessTokenExpiry(jwt({ exp: 1_800_000_000, email: "alex@example.test" }))).toBe(1_800_000_000_000);
    expect(accessTokenEmail(jwt({ exp: 1_800_000_000, email: "alex@example.test" }))).toBe("alex@example.test");
    expect([accessTokenExpiry("jwt_example"), accessTokenEmail("jwt_example"), accessTokenExpiry(jwt({ email: "a" })), accessTokenExpiry("a.!!!.b")]).toEqual([
      null,
      null,
      null,
      null,
    ]);
  });

  test("ends in N days, asks again in its last 3, and has ended at its exp", () => {
    const now = 1_800_000_000_000;
    const at = (ms: number) => accessStanding(jwt({ exp: (now + ms) / 1000 }), now);
    expect(at(10 * DAY)).toEqual({ endsAt: now + 10 * DAY, daysLeft: 10, ended: false, renewSoon: false });
    expect([at(3 * DAY)?.renewSoon, at(2 * DAY - 60_000)?.daysLeft]).toEqual([true, 2]);
    expect(at(0)).toEqual({ endsAt: now, daysLeft: 0, ended: true, renewSoon: true });
    expect([accessStanding(null, now), accessStanding("jwt_example", now)]).toEqual([null, null]);
    expect([accessStandingHint(at(DAY)!), accessStandingHint(at(5 * DAY)!), accessStandingHint(at(-DAY)!)]).toEqual([
      "Ends in 1 day",
      "Ends in 5 days",
      "Ended. Sign in again to connect from anywhere.",
    ]);
  });

  test("finds the host's Access token on its TLS address; a renewal as another account is refused", () => {
    expect(accessTokenOf({ routeHeaders: accessRouteHeaders(builtInHostOf(SERVER)!, "jwt_example") })).toBe("jwt_example");
    expect([accessTokenOf(undefined), accessTokenOf({})]).toEqual([null, null]);
    const sam = jwt({ email: "sam@example.test" });
    expect(renewalRefusal("alex@example.test", jwt({ email: "Alex@example.test" }))).toBeNull();
    expect(renewalRefusal("alex@example.test", sam)).toBe("Sign in as alex@example.test, the account this device belongs to.");
    expect([renewalRefusal(null, sam), renewalRefusal("alex@example.test", "jwt_example")]).toEqual([null, null]);
  });
});
