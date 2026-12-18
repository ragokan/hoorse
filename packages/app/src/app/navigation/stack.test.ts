// The route store's stack operations (`dismiss`, `dismissTo`, `dismissAll`): the Settings
// stack is the run of settings entries ending at the current route, and popped entries leave history.
//   nsh test src/app/navigation/stack.test.ts
import { effect } from "nsh";
import { expect, test } from "nsh/test";
import type { Route } from "./routes";
import { configureHosts, type ShellHosts } from "../hosts";
import { landingRoute, back, closeSettings, configureStartupHostIds, dismiss, dismissAll, dismissTo, history, navigate, persistLastRoute, resetNavigation, route, settingsCloseAction, stack, startNavigation, startupRestoredRoute } from "./router";
import { isCompact } from "../platform/form-factor";
import { lastSessionSelection } from "./last-session-selection";
import { STORAGE_KEYS, writeJson } from "../storage";
import { lastSessionSelectionStore } from "./last-session-selection";

const SESSION: Route = { kind: "session", hostId: "local", sessionId: "ses_1" };
const ROOT: Route = { kind: "settings", page: "" };
const SAVED_HOSTS: Route = { kind: "settings", page: "hosts" };
const DEVICE_HOST: Route = { kind: "settings", page: "hosts", hostId: "buildbox" };
const LOCAL_HOST: Route = { kind: "settings", page: "hosts", hostId: "local" };

function start(...routes: Route[]) {
  resetNavigation(SESSION);
  for (const r of routes) navigate(r);
}

const pages = () => history().map((r) => (r.kind === "settings" ? `settings:${r.page}:${r.hostId ?? ""}` : r.kind));

test("the Settings stack is the run of settings entries up to the current one", () => {
  start(ROOT, SAVED_HOSTS, DEVICE_HOST);
  expect(stack()).toEqual([ROOT, SAVED_HOSTS, DEVICE_HOST]);
  resetNavigation(SESSION);
  expect(stack()).toEqual([SESSION]);
});

test("dismiss(n) pops n entries, which leave history, and never leaves the stack", () => {
  start(ROOT, SAVED_HOSTS, DEVICE_HOST, LOCAL_HOST);
  dismiss(2);
  expect(route()).toEqual(SAVED_HOSTS);
  expect(pages()).toEqual(["session", "settings::", "settings:hosts:"]);
  dismiss(5);
  expect(route()).toEqual(ROOT);
  expect(pages()).toEqual(["session", "settings::"]);
});

test("Back drops the entry it leaves (no forward history)", () => {
  start(ROOT, SAVED_HOSTS, DEVICE_HOST);
  back();
  expect(route()).toEqual(SAVED_HOSTS);
  expect(pages()).toEqual(["session", "settings::", "settings:hosts:"]);
});

test("dismissTo pops back to the newest earlier entry of the stack, else replaces the current one", () => {
  start(ROOT, SAVED_HOSTS, DEVICE_HOST);
  dismissTo(ROOT);
  expect(pages()).toEqual(["session", "settings::"]);
  start(DEVICE_HOST);
  dismissTo(SAVED_HOSTS);
  expect(pages()).toEqual(["session", "settings:hosts:"]);
  // The search stays in the Settings stack: the session below it is not found, so it replaces.
  start(ROOT);
  dismissTo(SESSION);
  expect(pages()).toEqual(["session", "session"]);
});

test("dismissAll pops to the stack's first entry", () => {
  start(ROOT, SAVED_HOSTS, DEVICE_HOST);
  dismissAll();
  expect(pages()).toEqual(["session", "settings::"]);
});

test("closing Settings returns to the remembered last session, not the previous history entry", () => {
  lastSessionSelectionStore.remember({ serverId: "local", sessionID: "ses_2" });
  start(ROOT, SAVED_HOSTS);
  closeSettings();
  // Wide replaces with the selection; compact pops one entry (still in Settings).
  expect(route()).toEqual(isCompact() ? ROOT : { kind: "session", hostId: "local", sessionId: "ses_2" });
});

test("closing Settings with no remembered session re-resolves the startup route instead of stranding", async () => {
  lastSessionSelectionStore.remember(null);
  configureStartupHostIds(() => ["local"]);
  resetNavigation(ROOT);
  closeSettings();
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(route()).toEqual({ kind: "new", hostId: "local" });
});

test("startNavigation marks the restored route; navigating away supersedes it", async () => {
  await writeJson(STORAGE_KEYS.lastRoute, SESSION);
  resetNavigation();
  await startNavigation(() => ["local"]);
  expect(route()).toEqual(SESSION);
  expect(startupRestoredRoute()).toEqual(SESSION);
  navigate({ kind: "history" });
  expect(startupRestoredRoute()).toBeNull();
});

test("closing Settings after the visited child was deleted elsewhere returns to its parent", async () => {
  // The selection remembers the child and its parent (captureParent at visit time).
  lastSessionSelectionStore.remember({ serverId: "local", sessionID: "ses_child", parentSession: { serverId: "local", sessionID: "ses_parent" } });
  start({ kind: "session", hostId: "local", sessionId: "ses_child" }, ROOT);
  // Deleted elsewhere: the reconciled catalog no longer lists the child; the parent is live.
  lastSessionSelectionStore.reconcileSessions([{ id: "ses_parent", time: {} }], true);
  expect(lastSessionSelection()).toEqual({ serverId: "local", sessionID: "ses_parent" });
  closeSettings();
  expect(route()).toEqual(isCompact() ? { kind: "session", hostId: "local", sessionId: "ses_child" } : { kind: "session", hostId: "local", sessionId: "ses_parent" });
});

test("settingsCloseAction: compact pops, wide replaces with the remembered session, else startup resolves", () => {
  const selection = { serverId: "local", sessionID: "ses_2" } as const;
  expect(settingsCloseAction(true, true, selection)).toEqual({ kind: "back" });
  expect(settingsCloseAction(true, false, selection)).toEqual({ kind: "route", route: { kind: "session", hostId: "local", sessionId: "ses_2" } });
  expect(settingsCloseAction(false, true, selection)).toEqual({ kind: "route", route: { kind: "session", hostId: "local", sessionId: "ses_2" } });
  expect(settingsCloseAction(false, false, null)).toEqual({ kind: "startup" });
  expect(settingsCloseAction(true, false, null)).toEqual({ kind: "startup" });
});
// The screens that used to land on History (welcome, add host, a closed folder, a session that is not there) open
// the New session screen: the host they are about, else the first online host, else Welcome until one is online.
function hostsOnline(online: readonly string[]): ShellHosts {
  return {
    hostIds: () => ["local", "buildbox"],
    registryLoaded: () => true,
    ready: () => Promise.resolve(),
    anyHostOnline: () => online.length > 0,
    firstOnlineHostId: () => online[0] ?? null,
    hostIdForServerId: () => null,
    sessionFolder: () => null,
  } as unknown as ShellHosts;
}

test("landing opens New session on the host involved, else the first online host, else Welcome", () => {
  configureHosts(hostsOnline(["buildbox", "local"]));
  expect(landingRoute()).toEqual({ kind: "new", hostId: "buildbox" });
  expect(landingRoute("local")).toEqual({ kind: "new", hostId: "local" });
  configureHosts(hostsOnline([]));
  expect(landingRoute()).toEqual({ kind: "welcome" });
  expect(landingRoute("buildbox")).toEqual({ kind: "new", hostId: "buildbox" });
});

test("a navigation remembers its session in the same pass as the route, with the window's saving effect mounted", () => {
  lastSessionSelectionStore.remember(null);
  resetNavigation({ kind: "history" });
  const seen: string[] = [];
  effect(() => void seen.push(`${route().kind}:${lastSessionSelection()?.serverId ?? "-"}`));
  effect(() => persistLastRoute());
  navigate({ kind: "session", hostId: "local", sessionId: "ses_nav" });
  expect(lastSessionSelection()).toEqual({ serverId: "local", sessionID: "ses_nav" });
  // One pass for both: a reader of the route and the selection never sees the new route with the old selection.
  expect(seen).toEqual(["history:-", "session:local"]);
  // Leaving for a route with no selection keeps it.
  navigate({ kind: "history" });
  expect(lastSessionSelection()).toEqual({ serverId: "local", sessionID: "ses_nav" });
  expect(seen).toEqual(["history:-", "session:local", "history:local"]);
  // Back to a session is one pass as well, and remembers that session.
  navigate({ kind: "session", hostId: "local", sessionId: "ses_a" });
  navigate({ kind: "session", hostId: "local", sessionId: "ses_b" });
  expect(lastSessionSelection()).toEqual({ serverId: "local", sessionID: "ses_b" });
  seen.length = 0;
  back();
  expect(seen).toEqual(["session:local"]);
  expect(lastSessionSelection()).toEqual({ serverId: "local", sessionID: "ses_a" });
  lastSessionSelectionStore.remember(null);
});
