// Backup addresses (0.8.17): the route model, dialing plan, typed addresses, key faults and core's
// url-as-primary mapping. Covers which routes can be backups, changing routes, host routes and backup routes;
// the directSocket cases have no counterpart in core.
import { describe, expect, test } from "nsh/test";
import { HoorseCrypto } from "hoorse-crypto";
import { decodeDaemonPublicKey, type E2eePrimitives } from "../client/e2ee";
import { useNativeE2eeCrypto } from "./e2ee";
import type { DaemonTransportFactory, WebSocketLike } from "../client/daemon-client-transport-types";
import {
  BackupRouteMismatchError,
  backupAddressIssue,
  backupRouteIssue,
  backupTokenIssue,
  confirmRouteKeys,
  createEncryptedRoute,
  describeBackupRouteFailure,
  entryRoutes,
  formatRouteAddress,
  formatRouteKind,
  isLanConnection,
  LAN_ROUTE_STAGGER_MS,
  moveRouteUpIssue,
  needsRoutes,
  noteRouteAttempt,
  parseBackupAddress,
  pinningRouteIssue,
  planHostRoutes,
  readE2eeRouteSupport,
  routedClientOptions,
  routeHeadersIssue,
  routeIdAt,
  routeIndexOf,
  routeOfUrl,
  withBackupRoute,
  withEntryRoutes,
  withoutBackupRoute,
  withRouteMovedUp,
  type DirectTcpRoute,
  type HostRoutePlatform,
  type HostRoutes,
  type RoutedHost,
  type RouteKeyFaults,
} from "./routes";
import { HostProbeError } from "./probe";

// The app hands its native crypto over at launch (App.tsx); encrypted routes have no other.
useNativeE2eeCrypto(HoorseCrypto);

const KEY = "CzBVep_E6Q4zWH2ix-wRNluApcrvFDleg6jN8hc8YYY";
const OTHER_KEY = "A".repeat(43);
const tailnet: DirectTcpRoute = { id: "direct:100.64.0.1:3737", type: "directTcp", endpoint: "100.64.0.1:3737", useTls: false };
const lan: DirectTcpRoute = { id: "direct:192.168.0.211:3737", type: "directTcp", endpoint: "192.168.0.211:3737", useTls: false };
const cloudflare = createEncryptedRoute({ endpoint: "hoorse-studio.example.com:443", useTls: true, e2eePublicKey: KEY });
const encryptedLan = createEncryptedRoute({ endpoint: "192.168.0.211:3737", useTls: false, e2eePublicKey: KEY });
const ACCESS = { "CF-Access-Client-Id": "id.access", "CF-Access-Client-Secret": "access-secret" };

function profile(routes: HostRoutes, extra: Partial<RoutedHost> & { password?: string } = {}): RoutedHost & { password?: string } {
  return { routes, ...extra };
}

describe("which routes can be backups", () => {
  test("encrypted routes, the tailnet and this device can; a plain LAN address can't", () => {
    const cases: [DirectTcpRoute, string | null][] = [
      [cloudflare, null],
      [tailnet, null],
      [{ ...lan, id: "direct:localhost:3737", endpoint: "localhost:3737" }, null],
      [lan, "Only a Tailscale address can follow it unencrypted."],
      [encryptedLan, null],
    ];
    for (const [route, issue] of cases) expect(backupRouteIssue(route)).toBe(issue);
  });

  test("reads private and link-local addresses and .local names as LAN, not Tailscale or this device", () => {
    const cases: [string, boolean][] = [
      ["192.168.0.211:3737", true],
      ["10.0.0.5:3737", true],
      ["172.20.1.2:3737", true],
      ["172.32.1.2:3737", false],
      ["169.254.10.1:3737", true],
      ["studio.local:3737", true],
      ["[fd00::11]:3737", true],
      ["[fe80::1]:3737", true],
      ["100.64.0.1:3737", false],
      ["hoorse.example.com:443", false],
      ["localhost:3737", false],
    ];
    for (const [endpoint, local] of cases)
      expect(isLanConnection({ id: `direct:${endpoint}`, type: "directTcp", endpoint })).toBe(local);
  });

  test("sends request headers only over TLS", () => {
    expect(routeHeadersIssue(cloudflare)).toBeNull();
    expect(routeHeadersIssue(encryptedLan)).toBe("An access token needs a wss:// address.");
    expect(routeHeadersIssue(tailnet)).toBe("An access token needs a wss:// address.");
    expect(() => withBackupRoute(profile([tailnet]), encryptedLan, ACCESS)).toThrow("An access token needs a wss:// address.");
    expect(withBackupRoute(profile([tailnet]), encryptedLan).routes).toEqual([tailnet, encryptedLan]);
  });

  test("re-pins an encrypted first address in place, keeping its password", () => {
    const pinned = createEncryptedRoute({ endpoint: "192.168.0.211:3737", useTls: false, e2eePublicKey: OTHER_KEY });
    const host = profile([pinned, tailnet, cloudflare], { password: "daemon-secret" });
    const fixed = withBackupRoute(host, encryptedLan);
    expect(fixed.routes).toEqual([encryptedLan, tailnet, cloudflare]);
    expect(fixed.password).toBe("daemon-secret");
    // A plain first address at the same place is still not a backup of itself.
    expect(() =>
      withBackupRoute(profile([tailnet]), createEncryptedRoute({ endpoint: tailnet.endpoint, useTls: false, e2eePublicKey: KEY })),
    ).toThrow("This is already the host's primary address.");
  });

  test("adds a LAN address ahead of a tunnel backup and re-adds a backup where it stands", () => {
    const withLan = withBackupRoute(profile([tailnet, cloudflare]), encryptedLan);
    expect(withLan.routes).toEqual([tailnet, encryptedLan, cloudflare]);
    expect(formatRouteKind(encryptedLan)).toBe("LAN · End-to-end encrypted");
    expect(formatRouteKind(cloudflare)).toBe("End-to-end encrypted");
    expect(formatRouteKind(tailnet)).toBe("Tailscale");
    expect(formatRouteAddress(cloudflare)).toBe("wss://hoorse-studio.example.com");
    expect(formatRouteAddress(tailnet)).toBe("100.64.0.1:3737");

    // A changed key on the tunnel replaces it in its place, after the LAN address.
    const rekeyed = createEncryptedRoute({ endpoint: "hoorse-studio.example.com:443", useTls: true, e2eePublicKey: OTHER_KEY });
    expect(withBackupRoute(withLan, rekeyed).routes).toEqual([tailnet, encryptedLan, rekeyed]);
    const reordered = { ...withLan, routes: [tailnet, cloudflare, encryptedLan] as HostRoutes };
    expect(withBackupRoute(reordered, rekeyed).routes).toEqual([tailnet, rekeyed, encryptedLan]);
  });

  test("moves an encrypted LAN route ahead of Tailscale, with the password", () => {
    const host = withBackupRoute(profile([tailnet, cloudflare], { password: "daemon-secret" }), encryptedLan);
    expect(host.routes).toEqual([tailnet, encryptedLan, cloudflare]);
    const first = withRouteMovedUp(host, encryptedLan.id);
    expect(first.routes).toEqual([encryptedLan, tailnet, cloudflare]);
    expect(first.password).toBe("daemon-secret");
    // It vouches for the key, so more backups can be added through it.
    expect(pinningRouteIssue(encryptedLan)).toBeNull();
  });

  test("pins a key only over a session that can vouch for it", () => {
    expect(pinningRouteIssue(tailnet)).toBeNull();
    expect(pinningRouteIssue({ ...lan, id: "direct:localhost:3737", endpoint: "localhost:3737" })).toBeNull();
    expect(pinningRouteIssue({ ...lan, useTls: true })).toBeNull();
    expect(pinningRouteIssue(cloudflare)).toBeNull();
    expect(pinningRouteIssue(lan)).toMatch(/plain LAN address can't vouch/);
  });

  test("never moves a plain LAN primary behind a backup", () => {
    const host = profile([lan, cloudflare]);
    expect(moveRouteUpIssue(host, cloudflare.id)).toBe("Only a Tailscale address can follow it unencrypted.");
    expect(moveRouteUpIssue(host, lan.id)).toBe("Already first.");
    expect(() => withRouteMovedUp(host, cloudflare.id)).toThrow();
  });
});

describe("changing routes", () => {
  test("adds a backup with its token and removes both", () => {
    const added = withBackupRoute(profile([tailnet]), cloudflare, ACCESS);
    expect(added).toMatchObject({ routes: [tailnet, cloudflare], routeHeaders: { [cloudflare.id]: ACCESS } });
    const removed = withoutBackupRoute(added, cloudflare.id);
    expect(removed.routes).toEqual([tailnet]);
    expect("routeHeaders" in removed).toBe(false);
  });

  test("replaces a backup at the same address", () => {
    const rotated = createEncryptedRoute({ endpoint: cloudflare.endpoint, useTls: true, e2eePublicKey: OTHER_KEY });
    const host = withBackupRoute(profile([tailnet]), cloudflare, ACCESS);
    expect(withBackupRoute(host, rotated).routes).toEqual([tailnet, rotated]);
  });

  test("keeps a token-protected route's token through Move up and Move down", () => {
    const saved = profile([tailnet, cloudflare], { password: "daemon-secret", routeHeaders: { [cloudflare.id]: ACCESS } });
    const up = withRouteMovedUp(saved, cloudflare.id);
    expect(up).toMatchObject({ routes: [cloudflare, tailnet], password: "daemon-secret", routeHeaders: { [cloudflare.id]: ACCESS } });
    expect(withRouteMovedUp(up, tailnet.id)).toEqual(saved);
  });
});

describe("core's entries: url is the primary", () => {
  test("reads a saved URL as its route, the scheme's port when it names none", () => {
    expect(routeOfUrl("ws://100.64.0.1:3737/ws")).toEqual(tailnet);
    expect(routeOfUrl("wss://hoorse.example.com/ws")).toEqual({
      id: "direct:hoorse.example.com:443",
      type: "directTcp",
      endpoint: "hoorse.example.com:443",
      useTls: true,
    });
    expect(routeOfUrl("ws://127.0.0.1:3737/ws").endpoint).toBe("localhost:3737");
    expect(routeOfUrl("ws://192.168.0.211:3737/ws", KEY)).toEqual(encryptedLan);
  });

  test("moves url with the primary, and keeps a primary's own URL while it stays first", () => {
    const entry = { url: "ws://100.64.0.1:3737/custom", password: "daemon-secret" };
    const added = withEntryRoutes(entry, withBackupRoute(entryRoutes(entry), cloudflare, ACCESS));
    expect(added).toEqual({
      url: "ws://100.64.0.1:3737/custom",
      password: "daemon-secret",
      backups: [cloudflare],
      routeHeaders: { [cloudflare.id]: ACCESS },
    });
    const moved = withEntryRoutes(added, withRouteMovedUp(entryRoutes(added), cloudflare.id));
    expect(moved).toEqual({
      url: "wss://hoorse-studio.example.com/ws",
      password: "daemon-secret",
      e2eePublicKey: KEY,
      backups: [tailnet],
      routeHeaders: { [cloudflare.id]: ACCESS },
    });
    expect(entryRoutes(moved).routes).toEqual([cloudflare, tailnet]);
    const back = withEntryRoutes(moved, withRouteMovedUp(entryRoutes(moved), tailnet.id));
    expect(back).toEqual({ ...added, url: "ws://100.64.0.1:3737/ws" });
  });
});

function platform(overrides: Partial<HostRoutePlatform> = {}) {
  const sockets: { url: string; headers?: Record<string, string> }[] = [];
  const webSocketFactory = (url: string, options?: { headers?: Record<string, string> }) => {
    sockets.push({ url, ...(options?.headers ? { headers: options.headers } : {}) });
    return { readyState: 0, send() {}, close() {} } as unknown as WebSocketLike;
  };
  const encrypted: { inner: DaemonTransportFactory; key: Uint8Array; options?: { primitives?: E2eePrimitives | undefined } }[] = [];
  const encrypt = (inner: DaemonTransportFactory, key: Uint8Array, options?: { primitives?: E2eePrimitives | undefined }) => {
    encrypted.push({ inner, key, ...(options ? { options } : {}) });
    return inner;
  };
  return {
    sockets,
    encrypted,
    platform: { webSocketFactory, canSendHeaders: true, encrypt, ...overrides } satisfies HostRoutePlatform,
  };
}

describe("planning a host's routes", () => {
  test("dials the primary as before and an encrypted backup on /ws/e2ee through the cipher", () => {
    const { platform: target, encrypted, sockets } = platform();
    const plan = planHostRoutes({ routes: [tailnet, cloudflare], routeHeaders: { [cloudflare.id]: ACCESS } }, target);
    expect(plan.routes).toEqual([
      { id: "primary", url: "ws://100.64.0.1:3737/ws" },
      { id: "backup-1", url: "wss://hoorse-studio.example.com/ws/e2ee", headers: ACCESS },
    ]);
    expect(encrypted).toHaveLength(1);
    expect(encrypted[0]!.key).toEqual(decodeDaemonPublicKey(KEY));
    // The cipher wraps the plain socket, which sends the route's headers on the upgrade.
    plan.transportFactoryForRoute(plan.routes[1]!)({ url: plan.routes[1]!.url, headers: plan.routes[1]!.headers });
    expect(sockets).toEqual([{ url: "wss://hoorse-studio.example.com/ws/e2ee", headers: ACCESS }]);
  });

  test("encrypts with the crypto the caller passes, else the app's native module", () => {
    const injected = { name: "injected" } as unknown as E2eePrimitives;
    const passed = platform({ e2eePrimitives: injected });
    planHostRoutes({ routes: [tailnet, cloudflare] }, passed.platform);
    expect(passed.encrypted[0]!.options).toEqual({ primitives: injected });
    const own = platform();
    planHostRoutes({ routes: [tailnet, cloudflare] }, own.platform);
    expect(own.encrypted[0]!.options!.primitives).toBe(HoorseCrypto);
  });

  test("dials an encrypted LAN route first on /ws/e2ee and never sends it headers", () => {
    const { platform: target, sockets } = platform();
    const plan = planHostRoutes(
      { routes: [encryptedLan, tailnet, cloudflare], routeHeaders: { [encryptedLan.id]: ACCESS, [cloudflare.id]: ACCESS } },
      target,
    );
    // At home it opens in milliseconds; elsewhere Tailscale starts 300 ms later, not a second.
    expect(plan.routes).toEqual([
      { id: "primary", url: "ws://192.168.0.211:3737/ws/e2ee", staggerMs: LAN_ROUTE_STAGGER_MS },
      { id: "backup-1", url: "ws://100.64.0.1:3737/ws" },
      { id: "backup-2", url: "wss://hoorse-studio.example.com/ws/e2ee", headers: ACCESS },
    ]);
    plan.transportFactoryForRoute(plan.routes[0]!)({ url: plan.routes[0]!.url });
    expect(sockets).toEqual([{ url: "ws://192.168.0.211:3737/ws/e2ee" }]);
  });

  test("keeps a plain route with stored headers where WebSocket can't send them, sending none", () => {
    const { platform: target } = platform({ canSendHeaders: false });
    const plan = planHostRoutes({ routes: [tailnet, encryptedLan], routeHeaders: { [encryptedLan.id]: ACCESS } }, target);
    expect(plan.routes).toEqual([
      { id: "primary", url: "ws://100.64.0.1:3737/ws", staggerMs: LAN_ROUTE_STAGGER_MS },
      { id: "backup-1", url: "ws://192.168.0.211:3737/ws/e2ee", staggerMs: LAN_ROUTE_STAGGER_MS },
    ]);
  });

  test("leaves a route that needs headers out where WebSocket can't send them, keeping the others' ids", () => {
    const third: DirectTcpRoute = { ...cloudflare, id: "e2ee:other.example.com:443", endpoint: "other.example.com:443" };
    const plan = planHostRoutes(
      { routes: [tailnet, cloudflare, third], routeHeaders: { [cloudflare.id]: ACCESS } },
      platform({ canSendHeaders: false }).platform,
    );
    expect(plan.routes.map((route) => route.id)).toEqual(["primary", "backup-2"]);
    expect(plan.connections.get("backup-2")).toBe(third);
    // NSH's WebSocket can't send headers: the default leaves such a route out, as is the desktop convention.
    expect(planHostRoutes({ routes: [tailnet, cloudflare], routeHeaders: { [cloudflare.id]: ACCESS } }).routes.map((route) => route.id)).toEqual([
      "primary",
    ]);
  });

  test("dials the primary at its saved URL, path included", () => {
    const plan = planHostRoutes({ routes: [tailnet, cloudflare] }, { ...platform().platform, primaryUrl: "ws://100.64.0.1:3737/custom" });
    expect(plan.routes[0]).toEqual({ id: "primary", url: "ws://100.64.0.1:3737/custom" });
  });

  test("has no transport for a route it didn't plan, rather than a plain socket", () => {
    const plan = planHostRoutes({ routes: [tailnet, cloudflare] }, platform().platform);
    expect(() => plan.transportFactoryForRoute({ id: "backup-7", url: "wss://x/ws/e2ee" })).toThrow("No transport for this route");
  });

  test("returns to the primary only when there is a backup to leave", () => {
    const { platform: target } = platform();
    expect(routedClientOptions({ routes: [tailnet, cloudflare] }, target).returnToPrimary).toBe(true);
    expect(routedClientOptions({ routes: [cloudflare] }, target).returnToPrimary).toBe(false);
    const unreadable = { ...cloudflare, e2eePublicKey: "not-a-key" };
    expect(() => routedClientOptions({ routes: [unreadable] }, target)).toThrow("This device can't use any of the host's addresses.");
  });

  test("keeps a single plain route on the one-URL client and names routes by place", () => {
    expect(needsRoutes({ routes: [tailnet] })).toBe(false);
    expect(needsRoutes({ routes: [cloudflare] })).toBe(true);
    expect(needsRoutes({ routes: [tailnet, cloudflare] })).toBe(true);
    expect([0, 1, 2].map(routeIdAt)).toEqual(["primary", "backup-1", "backup-2"]);
    expect(routeIndexOf("backup-2")).toBe(2);
    expect(routeIndexOf("default")).toBeNull();
    expect(routeIndexOf(null)).toBeNull();
  });
});

describe("backup addresses", () => {
  test("reads what was typed", () => {
    const cases: [string, { endpoint: string; useTls: boolean }][] = [
      ["wss://hoorse.example.com", { endpoint: "hoorse.example.com:443", useTls: true }],
      ["https://hoorse.example.com/ws/e2ee", { endpoint: "hoorse.example.com:443", useTls: true }],
      ["hoorse.example.com:8443", { endpoint: "hoorse.example.com:8443", useTls: true }],
      ["ws://studio.tail1234.ts.net:3737", { endpoint: "studio.tail1234.ts.net:3737", useTls: false }],
      // A LAN address as typed: an IP or .local name means ws://, and the daemon's port by default.
      ["192.168.0.211:3737", { endpoint: "192.168.0.211:3737", useTls: false }],
      ["192.168.0.211", { endpoint: "192.168.0.211:3737", useTls: false }],
      ["ws://192.168.0.211", { endpoint: "192.168.0.211:3737", useTls: false }],
      ["studio.local", { endpoint: "studio.local:3737", useTls: false }],
      ["[fd00::11]:3737", { endpoint: "[fd00::11]:3737", useTls: false }],
      ["hoorse.example.com", { endpoint: "hoorse.example.com:443", useTls: true }],
    ];
    for (const [input, expected] of cases) expect(parseBackupAddress(input)).toEqual(expected);
  });

  test("refuses what can't be a backup's address", () => {
    const cases: [string, string][] = [
      ["", "Enter the backup's address."],
      ["wss://hoorse.example.com/other", "Use the address without a path, or with /ws/e2ee."],
      ["wss://user:pass@hoorse.example.com", "Leave the user name and password out of the address."],
      ["ftp://hoorse.example.com", "Use a wss:// or ws:// address."],
    ];
    for (const [input, issue] of cases) expect(backupAddressIssue(input)).toBe(issue);
  });

  test("allows ws:// on the LAN, the tailnet and this device: every backup is encrypted", () => {
    expect(backupAddressIssue("ws://192.168.0.211:3737")).toBeNull();
    expect(backupAddressIssue("ws://hoorse.example.com")).toBeNull();
    expect(backupAddressIssue("ws://100.64.0.1:3737")).toBeNull();
    expect(backupAddressIssue("ws://localhost:3737")).toBeNull();
  });

  test("takes an access token only on a TLS address", () => {
    expect(backupTokenIssue("ws://192.168.0.211:3737")).toBe("An access token needs a wss:// address.");
    expect(backupTokenIssue("wss://hoorse.example.com")).toBeNull();
    expect(backupTokenIssue("hoorse.example.com")).toBeNull();
    // An address that doesn't parse is the address field's error, not the token's.
    expect(backupTokenIssue("ftp://hoorse.example.com")).toBeNull();
  });

  test("reads the daemon's key from any server_info that carries a valid one", () => {
    expect(readE2eeRouteSupport({ e2eePublicKey: KEY, features: { e2eeRoutes: true } })).toBe(KEY);
    // No features flag gates it any more: the key alone (validated) decides.
    expect(readE2eeRouteSupport({ e2eePublicKey: KEY })).toBe(KEY);
    expect(readE2eeRouteSupport({ e2eePublicKey: "short", features: { e2eeRoutes: true } })).toBeNull();
    expect(readE2eeRouteSupport({ e2eePublicKey: "short" })).toBeNull();
    expect(readE2eeRouteSupport(null)).toBeNull();
  });

  test("names a key the address could not prove, another daemon and a timeout", () => {
    const keyFailure = new HostProbeError("Transport closed", {
      reason: "Transport closed",
      lastError: "Transport closed (code 4003)",
      failureCode: "e2ee_handshake_failed",
    });
    // Close text alone is whatever the TLS peer sent; only the client's fixed code counts.
    const forged = new HostProbeError("Transport closed", {
      reason: "e2ee_handshake_failed",
      lastError: "Transport closed (code 4003): e2ee_handshake_failed",
    });
    expect(describeBackupRouteFailure(forged)).toBe("Couldn't connect through this address: Transport closed");
    expect(describeBackupRouteFailure(keyFailure)).toBe(
      "This address didn't prove it reaches this host's daemon. Check that it leads to this host.",
    );
    expect(describeBackupRouteFailure(new BackupRouteMismatchError("srv_other"))).toBe("This address reached another daemon (srv_other).");
    expect(describeBackupRouteFailure(new HostProbeError("Connection timed out", { reason: "Connection timed out", lastError: null }))).toBe(
      "This address didn't answer in time.",
    );
    expect(
      describeBackupRouteFailure(
        new HostProbeError("Incorrect password", { reason: null, lastError: null, authFailureReason: "incorrect_password" }),
      ),
    ).toBe("The daemon refused this device's saved password through this address.");
  });
});

describe("key faults", () => {
  const none: RouteKeyFaults = new Map();

  test("a failed handshake is a neutral note until the route wins or ends another way", () => {
    const noted = noteRouteAttempt(none, [{ routeId: "backup-1", failure: "e2ee_handshake_failed" }]);
    expect([...noted]).toEqual([["backup-1", "unverified"]]);
    expect(noteRouteAttempt(noted, [{ routeId: "backup-1", failure: "connect_timeout" }]).size).toBe(0);
    expect(noteRouteAttempt(noted, [{ routeId: "backup-1", outcome: "won" }]).size).toBe(0);
    // Nothing changed: the same map, so a signal holding it doesn't notify.
    expect(noteRouteAttempt(noted, [{ routeId: "primary", outcome: "won" }])).toBe(noted);
  });

  test("a trusted session marks a pin it contradicts as changed, and clears it once it matches", () => {
    const routes: HostRoutes = [tailnet, cloudflare];
    const changed = confirmRouteKeys(none, routes, { e2eePublicKey: OTHER_KEY });
    expect([...changed]).toEqual([["backup-1", "key_changed"]]);
    // A later failed handshake doesn't soften it.
    expect(noteRouteAttempt(changed, [{ routeId: "backup-1", failure: "e2ee_handshake_failed" }])).toBe(changed);
    expect(confirmRouteKeys(changed, routes, { e2eePublicKey: KEY }).size).toBe(0);
    // A trusted session without a valid key says nothing about pins.
    expect(confirmRouteKeys(changed, routes, { e2eePublicKey: "short" })).toBe(changed);
  });
});