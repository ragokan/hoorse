// Session deep links (src/app/root.tsx `openSessionDeepLink`): a link opens its session when the
// host is connected, when it is saved (its entry carries the daemon's serverId) or once either
// becomes true; until then it waits in the pending queue instead of being dropped, as the
// default app's window-ready inbox plus host boundary do (desktop session-navigation).
//   nsh test -j 1 src/app/deep-link.test.ts
import { signal } from "nsh";
import { expect, test } from "nsh/test";
import { configureHosts, type ShellHosts } from "./hosts";
import { resetNavigation, route } from "./navigation/router";
import {
  clearPendingDeepLinks,
  flushPendingDeepLinks,
  openSessionDeepLink,
  pendingDeepLinkCount,
} from "./root";

interface FakeHosts {
  hosts: ShellHosts;
  setLoaded(loaded: boolean): void;
  setHostIds(ids: readonly string[]): void;
  setLive(serverId: string, hostId: string | null): void;
  setSaved(serverId: string, hostId: string | null): void;
}

function fakeHosts(): FakeHosts {
  const loaded = signal(false);
  const ids = signal<readonly string[]>([]);
  const live = new Map<string, string>();
  const saved = new Map<string, string>();
  const hosts: ShellHosts = {
    hostIds: () => ids(),
    registryLoaded: () => loaded(),
    ready: () => Promise.resolve(),
    anyHostOnline: () => live.size > 0,
    firstOnlineHostId: () => null,
    hostIdForServerId: (serverId) => live.get(serverId) ?? null,
    hostIdForSavedServerId: (serverId) => saved.get(serverId) ?? null,
    sessionFolder: () => null,
  };
  return {
    hosts,
    setLoaded: (v) => loaded.set(v),
    setHostIds: (v) => ids.set(v),
    setLive: (serverId, hostId) => {
      if (hostId) live.set(serverId, hostId);
      else live.delete(serverId);
    },
    setSaved: (serverId, hostId) => {
      if (hostId) saved.set(serverId, hostId);
      else saved.delete(serverId);
    },
  };
}

function setup(): FakeHosts {
  const fake = fakeHosts();
  configureHosts(fake.hosts);
  resetNavigation();
  // The queue is module state: nothing queued by an earlier test waits here.
  clearPendingDeepLinks();
  return fake;
}

test("a link for a saved host that is not connected yet opens its session", () => {
  const fake = setup();
  fake.setLoaded(true);
  fake.setHostIds(["host-a"]);
  fake.setSaved("srv_a", "host-a");
  // No live link: the host is saved but offline, so the serverId only names its saved entry.
  expect(openSessionDeepLink("hoorse://h/srv_a/s/ses_1")).toBe(true);
  expect(route()).toEqual({ kind: "session", hostId: "host-a", sessionId: "ses_1" });
  expect(pendingDeepLinkCount()).toBe(0);
});

test("Hoorse Beta's own scheme opens a session like hoorse://", () => {
  const fake = setup();
  fake.setLoaded(true);
  fake.setHostIds(["host-a"]);
  fake.setSaved("srv_a", "host-a");
  expect(openSessionDeepLink("hoorse-beta://h/srv_a/s/ses_beta")).toBe(true);
  expect(route()).toEqual({ kind: "session", hostId: "host-a", sessionId: "ses_beta" });
  // Any other scheme is still not a session link.
  expect(openSessionDeepLink("hoorse-nightly://h/srv_a/s/ses_x")).toBe(false);
});

test("a link that arrives before the hosts load waits, then opens its session", () => {
  const fake = setup();
  expect(openSessionDeepLink("hoorse://h/srv_a/s/ses_2")).toBe(true);
  expect(route()).toEqual({ kind: "startup" });
  expect(pendingDeepLinkCount()).toBe(1);
  fake.setSaved("srv_a", "host-a");
  fake.setHostIds(["host-a"]);
  fake.setLoaded(true);
  flushPendingDeepLinks();
  expect(route()).toEqual({ kind: "session", hostId: "host-a", sessionId: "ses_2" });
  expect(pendingDeepLinkCount()).toBe(0);
});

test("a link whose host cannot be named yet waits (once) until the host appears", () => {
  const fake = setup();
  fake.setLoaded(true);
  fake.setHostIds(["host-b"]);
  // host-b is saved by address and has never connected, so nothing names srv_b yet.
  expect(openSessionDeepLink("hoorse://h/srv_b/s/ses_3")).toBe(true);
  expect(openSessionDeepLink("hoorse://h/srv_b/s/ses_3")).toBe(true);
  expect(route()).toEqual({ kind: "startup" });
  expect(pendingDeepLinkCount()).toBe(1);
  fake.setSaved("srv_b", "host-b");
  flushPendingDeepLinks();
  expect(route()).toEqual({ kind: "session", hostId: "host-b", sessionId: "ses_3" });
  expect(pendingDeepLinkCount()).toBe(0);
});

test("a queued link expires after its TTL instead of navigating whenever the host appears", () => {
  const fake = setup();
  fake.setLoaded(true);
  expect(openSessionDeepLink("hoorse://h/srv_old/s/ses_old")).toBe(true);
  expect(pendingDeepLinkCount()).toBe(1);
  fake.setSaved("srv_old", "host-a");
  fake.setHostIds(["host-a"]);
  // Long after it was queued: flushed as expired, never delivered.
  flushPendingDeepLinks(Date.now() + 24 * 60 * 60 * 1000);
  expect(route()).toEqual({ kind: "startup" });
  expect(pendingDeepLinkCount()).toBe(0);
});

test("the pending queue is bounded: the oldest link gives way past the bound", () => {
  const fake = setup();
  fake.setLoaded(true);
  for (let i = 0; i < 17; i++) {
    expect(openSessionDeepLink(`hoorse://h/srv_${i}/s/ses_${i}`)).toBe(true);
  }
  expect(pendingDeepLinkCount()).toBe(16);
  // The first link was evicted: naming its host delivers nothing.
  fake.setSaved("srv_0", "host-a");
  flushPendingDeepLinks();
  expect(route()).toEqual({ kind: "startup" });
  // The last link queued is still there.
  fake.setSaved("srv_16", "host-a");
  flushPendingDeepLinks();
  expect(route()).toEqual({ kind: "session", hostId: "host-a", sessionId: "ses_16" });
  clearPendingDeepLinks();
});

test("a queued link is delivered through the live serverId when its host connects", () => {
  const fake = setup();
  fake.setLoaded(true);
  fake.setHostIds(["host-c"]);
  expect(openSessionDeepLink("hoorse://h/srv_c/s/ses_4")).toBe(true);
  expect(route()).toEqual({ kind: "startup" });
  fake.setLive("srv_c", "host-c");
  flushPendingDeepLinks();
  expect(route()).toEqual({ kind: "session", hostId: "host-c", sessionId: "ses_4" });
  expect(pendingDeepLinkCount()).toBe(0);
});

test("queued links deliver in arrival order, and a repeated link goes to the back of the queue", () => {
  const fake = setup();
  fake.setLoaded(true);
  fake.setHostIds(["host-a"]);
  expect(openSessionDeepLink("hoorse://h/srv_a/s/ses_first")).toBe(true);
  expect(openSessionDeepLink("hoorse://h/srv_a/s/ses_second")).toBe(true);
  // The twin of the first replaces it and queues after the second: the order is second, first.
  expect(openSessionDeepLink("hoorse://h/srv_a/s/ses_first")).toBe(true);
  expect(pendingDeepLinkCount()).toBe(2);
  fake.setSaved("srv_a", "host-a");
  flushPendingDeepLinks();
  // The last link delivered is the one the window shows.
  expect(route()).toEqual({ kind: "session", hostId: "host-a", sessionId: "ses_first" });
  expect(pendingDeepLinkCount()).toBe(0);
});