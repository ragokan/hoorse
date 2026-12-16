// Trustme's connection logic: the sign-in code, the sign-in link, the built-in host from the build's server, redeeming a code
// against a fake daemon, the device RPCs' parsing, the QR encoder, and the Devices page's formatting.
//   nsh test -j 1 src/trustme/connect/dev/connect.test.ts
import { describe, expect, test } from "nsh/test";
import type { OpenCodeApi } from "../../../core";
import { planHostRoutes } from "../../../core/hosts/routes";
import type { E2eePrimitives } from "../../../core/client/e2ee";
import { CODE_LENGTH, displayCode, formatCodeInput, normalizeCode } from "../code";
import { deviceDetail, timeLeft } from "../devices";
import { builtInHostOf, DEVICE_REDEEM_PATH, DEVICE_WS_PATH, redeemUrls, TRUSTME_HOST_ID, usableServer } from "../host";
import { codeFromLink, signInLink } from "../link";
import { qrBars, qrModules } from "../qr";
import { RedeemError, redeemDeviceCode, WRONG_CODE_TEXT } from "../redeem";
import { listDevices, pairDevice, parseDevice, revokeDevice } from "../rpc";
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

describe("the sign-in code", () => {
  test("reads any way a person types it: case, dash, spaces and Crockford's look-alikes", () => {
    expect(normalizeCode("abcde-fghjk")).toBe("ABCDEFGHJK");
    expect(normalizeCode(" ABCDE FGHJK ")).toBe("ABCDEFGHJK");
    expect(normalizeCode("0123456789")).toBe("0123456789");
    expect(normalizeCode("oIl0o-1l1io")).toBe("0110011110");
    expect(normalizeCode("ABCDEFGHJK")).toBe(normalizeCode("abcdefghjk"));
  });

  test("refuses anything that is not ten characters of the alphabet", () => {
    for (const text of ["", "ABCDE", "ABCDEFGHJ", "ABCDEFGHJKM", "ABCDE-FGHJU", "ABCDE-FGHJ!"]) expect([text, normalizeCode(text)]).toEqual([text, null]);
    expect(CODE_LENGTH).toBe(10);
  });

  test("the field shows canonical characters, a dash after the fifth, at most ten", () => {
    expect(formatCodeInput("")).toBe("");
    expect(formatCodeInput("abc")).toBe("ABC");
    expect(formatCodeInput("abcdef")).toBe("ABCDE-F");
    expect(formatCodeInput("abcde-fghjkmnp")).toBe("ABCDE-FGHJK");
    expect(formatCodeInput("u!u")).toBe("");
    expect(displayCode("ABCDEFGHJK")).toBe("ABCDE-FGHJK");
  });
});

describe("the sign-in link", () => {
  test("carries the code and brings it back", () => {
    const link = signInLink("trustme", "ABCDEFGHJK");
    expect(link).toBe("trustme://signin?code=ABCDEFGHJK");
    expect(codeFromLink(link, "trustme")).toBe("ABCDEFGHJK");
    expect(codeFromLink("trustme://signin?code=abcde-fghjk", "trustme")).toBe("ABCDEFGHJK");
  });

  test("ignores other links, other schemes and bad codes", () => {
    expect(codeFromLink("trustme://session/ses_1", "trustme")).toBeNull();
    expect(codeFromLink("other://signin?code=ABCDEFGHJK", "trustme")).toBeNull();
    expect(codeFromLink("trustme://signin?code=short", "trustme")).toBeNull();
    expect(codeFromLink("trustme://signin", "trustme")).toBeNull();
    expect(codeFromLink("not a url", "trustme")).toBeNull();
  });
});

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

  test("the redeem endpoint is on each address, over https where the address is TLS", () => {
    expect(redeemUrls(SERVER)).toEqual([
      `https://trustme.example.test:443${DEVICE_REDEEM_PATH}`,
      `http://100.64.0.9:3739${DEVICE_REDEEM_PATH}`,
    ]);
  });
});

/** A daemon's redeem endpoint as a fetch: records what it was asked and answers from `replies`, one per call. */
function fakeDaemon(replies: (Response | Error)[]) {
  const calls: { url: string; body: unknown; method: string }[] = [];
  const request = (async (input: string, init?: RequestInit) => {
    calls.push({ url: String(input), method: String(init?.method), body: JSON.parse(String(init?.body)) });
    const reply = replies.shift();
    if (!reply) throw new Error("no more replies");
    if (reply instanceof Error) throw reply;
    return reply;
  }) as unknown as typeof fetch;
  return { calls, request };
}
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const INPUT = { code: "ABCDEFGHJK", name: "Android", platform: "android" };
const failureOf = (promise: Promise<unknown>) => promise.then(() => null, (error: unknown) => error as RedeemError);

describe("redeeming a code", () => {
  test("posts the code, the device's name and platform, and returns the token", async () => {
    const daemon = fakeDaemon([json(200, { token: "tok_1" })]);
    expect(await redeemDeviceCode(SERVER, INPUT, daemon.request)).toBe("tok_1");
    expect(daemon.calls).toEqual([{ url: `https://trustme.example.test:443${DEVICE_REDEEM_PATH}`, method: "POST", body: INPUT }]);
  });

  test("a wrong or expired code says so, in the daemon's words, without trying another address", async () => {
    const daemon = fakeDaemon([json(400, { error: WRONG_CODE_TEXT }), json(200, { token: "never" })]);
    const failure = await failureOf(redeemDeviceCode(SERVER, INPUT, daemon.request));
    expect(failure instanceof RedeemError).toBe(true);
    expect(failure?.reason).toBe("wrong");
    expect(failure?.message).toBe("That code is wrong or has expired");
    expect(daemon.calls).toHaveLength(1);
  });

  test("a rate limit is its own message", async () => {
    const failure = await failureOf(redeemDeviceCode(SERVER, INPUT, fakeDaemon([json(429, {})]).request));
    expect(failure?.reason).toBe("rate-limited");
    expect(failure?.message).toMatch(/Too many tries/);
  });

  test("an address that can't be reached moves on to the next; none reachable says so", async () => {
    const second = fakeDaemon([new Error("offline"), json(200, { token: "tok_2" })]);
    expect(await redeemDeviceCode(SERVER, INPUT, second.request)).toBe("tok_2");
    expect(second.calls.map((call) => call.url)).toEqual([
      `https://trustme.example.test:443${DEVICE_REDEEM_PATH}`,
      `http://100.64.0.9:3739${DEVICE_REDEEM_PATH}`,
    ]);
    const none = await failureOf(redeemDeviceCode(SERVER, INPUT, fakeDaemon([new Error("a"), new Error("b")]).request));
    expect(none?.reason).toBe("unreachable");
  });

  test("an answer without a token is not a sign-in", async () => {
    expect((await failureOf(redeemDeviceCode(SERVER, INPUT, fakeDaemon([json(200, {})]).request)))?.reason).toBe("unexpected");
  });

  test("something answering in the daemon's place moves on to the next address", async () => {
    // The tunnel's sign-in redirect (the device path without its bypass), the sign-in page it leads to, a proxy's error and a
    // refused address are not the daemon: the tailnet address still signs in.
    const notDaemon = [
      new Response(null, { status: 302, headers: { location: "https://login.example.test/" } }),
      new Response("<html>Sign in</html>", { status: 200, headers: { "content-type": "text/html" } }),
      new Response("<html>Bad gateway</html>", { status: 502, headers: { "content-type": "text/html" } }),
      json(403, { error: "Not here" }),
      json(500, {}),
    ];
    for (const reply of notDaemon) {
      const daemon = fakeDaemon([reply, json(200, { token: "tok_3" })]);
      expect(await redeemDeviceCode(SERVER, INPUT, daemon.request)).toBe("tok_3");
      expect(daemon.calls).toHaveLength(2);
    }
    const nowhere = fakeDaemon([new Response(null, { status: 302, headers: { location: "https://login.example.test/" } }), new Error("offline")]);
    expect((await failureOf(redeemDeviceCode(SERVER, INPUT, nowhere.request)))?.reason).toBe("unreachable");
  });

  test("no message names Hoorse", () => {
    for (const reason of ["wrong", "rate-limited", "unreachable", "unexpected"] as const) expect(new RedeemError(reason).message).not.toMatch(/hoorse/i);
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

  test("pairs a device (a code and when it expires), and revokes one by id", async () => {
    const { api, calls } = fakeApi((method) => (method === "trustme.devices.pair" ? { code: "ABCDEFGHJK", expiresAt: 9_000 } : { ok: true }));
    expect(await pairDevice(api)).toEqual({ code: "ABCDEFGHJK", expiresAt: 9_000 });
    await revokeDevice(api, "dev_2");
    expect(calls).toEqual([["trustme.devices.pair", {}], ["trustme.devices.revoke", { id: "dev_2" }]]);
    await expect(pairDevice(fakeApi(() => ({})).api)).rejects.toThrow("unexpected code");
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

  test("a code has its time left as minutes and seconds, then none", () => {
    expect(timeLeft(600_000, 0)).toBe("10:00");
    expect(timeLeft(600_000, 541_500)).toBe("0:59");
    expect(timeLeft(600_000, 600_000)).toBeNull();
    expect(timeLeft(600_000, 700_000)).toBeNull();
  });
});

describe("the QR encoder", () => {
  // Read back by a platform barcode reader (Apple Vision) when this was written: the golden is its matrix.
  const LINK = "trustme://signin?code=ABCDEFGHJK";
  const GOLDEN = [
    "#######.#.###.....##..#######",
    "#.....#..#......#.##..#.....#",
    "#.###.#..#.#.#.####.#.#.###.#",
    "#.###.#.#.....#######.#.###.#",
    "#.###.#.##..###.#.#.#.#.###.#",
    "#.....#.#.##.###.###..#.....#",
    "#######.#.#.#.#.#.#.#.#######",
    "........#.#...#..#..#........",
    "#...#.####.#.####..#######..#",
    ".#...#.#..###.....#...#######",
    "...#..######.###......#..##.#",
    ".#...#...#...#.####.#..###..#",
    "##..###..#####.....###.....#.",
    "#.####.#.##.###.#.#...###.###",
    ".#.####..###....###.#...#...#",
    "#...#....##...#..#.###.#.#.#.",
    "##.#.##.##...###....##.#.#...",
    "##..#..##.........#...###..##",
    "..#..###.#.#.###.##.##..##..#",
    "..##.#..###..#..####..#.##.##",
    "###...##.#.###.#...#######.#.",
    "........#######.#.###...#.###",
    "#######.#.##...##.###.#.##..#",
    "#.....#..####.#.##.##...#..##",
    "#.###.#.#....###...######....",
    "#.###.#..##.....#.#..#...#..#",
    "#.###.#...##...##.####.#..###",
    "#.....#.....#..######...#..##",
    "#######.#####.##...##.##.#.#.",
  ];

  test("matches the golden matrix for the sign-in link (version 3, 29 modules)", () => {
    expect(qrModules(LINK).map((row) => row.map((dark) => (dark ? "#" : ".")).join(""))).toEqual(GOLDEN);
  });

  test("has the finder patterns, the timing lines and the dark module", () => {
    const m = qrModules(LINK);
    const size = m.length;
    for (const [x0, y0] of [[0, 0], [size - 7, 0], [0, size - 7]] as const) {
      for (let d = 0; d < 7; d++) {
        expect(m[y0]![x0 + d]).toBe(true);
        expect(m[y0 + 6]![x0 + d]).toBe(true);
        expect(m[y0 + d]![x0]).toBe(true);
        expect(m[y0 + d]![x0 + 6]).toBe(true);
      }
      expect(m[y0 + 3]![x0 + 3]).toBe(true);
      expect(m[y0 + 1]![x0 + 1]).toBe(false);
    }
    for (let i = 8; i < size - 8; i++) {
      expect(m[6]![i]).toBe(i % 2 === 0);
      expect(m[i]![6]).toBe(i % 2 === 0);
    }
    expect(m[size - 8]![8]).toBe(true);
  });

  test("picks the version by length and refuses what doesn't fit", () => {
    expect(qrModules("hi")).toHaveLength(21);
    expect(qrModules(LINK)).toHaveLength(29);
    expect(qrModules("x".repeat(100))).toHaveLength(41);
    expect(() => qrModules("x".repeat(200))).toThrow("too long");
  });

  test("bars cover exactly the dark modules", () => {
    const m = qrModules(LINK);
    const dark = m.reduce((sum, row) => sum + row.filter(Boolean).length, 0);
    const bars = qrBars(m);
    expect(bars.reduce((sum, bar) => sum + bar.length, 0)).toBe(dark);
    expect(bars.length).toBeLessThan(dark);
  });
});
