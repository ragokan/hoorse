// Dev entry for the settings, hosts and system packages: the shell over a Core with the three
// installed, fakes for the daemon probe and notifications, and the local daemon over the
// `hoorse-local-daemon` nshm, which headless runs replace with its fake Mac (no real daemon, no OS).
//   nsh build src/features/settings/dev/Entry.tsx -o .nsh/settings-out
//   nsh test src/features/settings/dev/settings.test.tsx
// Storage "@hoorse:dev/settings-route": the route to open once started (default Settings › Appearance).
// Storage "@hoorse:dev/settings-core": "fixture" (default: the fixture Core), "registry" (a real Core
// over a HostRegistry that never connects, with one saved remote: add, rename, remove act on it) or
// "saved" (the same, over the hosts saved in Storage "core.hosts.v1", which a test seeds).
// The local daemon: a test drives the fake Mac with `app.fake("hoorse-local-daemon", …)`
// (native/hoorse-local-daemon/src/fake.rs): a daemon the service or someone else runs, a failing start, the
// commands the app ran. The fake starts empty: no daemon runs and the setting is off. On the web, where
// the nshm isn't linked, web-mac.ts stands in: the service's daemon runs and the setting is on.
// Storage "@hoorse:dev/settings-notify": "granted" (default), "default" (asks; granted), "denied",
// "unavailable" or "undelivered" (granted; show() says no). Shown notifications are written to
// "@hoorse:dev/shown" (a JSON list) and the Dock badge to "@hoorse:dev/badge", for tests to read.
// Storage "@hoorse:dev/settings-stream": stream a turn and, for a root session, announce its completion.
// Storage "@hoorse:dev/settings-auth": a fixture host id whose daemon refuses the password once started.
// Storage "@hoorse:dev/settings-fonts": a JSON list of the listed fonts (Settings › Appearance's menus) the probe
// reports as installed; the menus offer the bundled fonts regardless. Headless runs measure nothing, so unset, every
// listed font is installed; "[]" reports none.
import { effect, mount, platform, Storage, Text, untracked, View } from "nsh";
import { navigate, HoorseApp, route, type Route } from "../../../app";
import { createCore, describeAuthFailure, HostProbeError, type Core } from "../../../core";
import { withExtFixtures } from "../../../core/ext/fixtures";
import { createFixtureCore, fixtureLink, fixtureTransport } from "../../../core/fixtures";
import { loadLocalDaemonNativeModule } from "../../../core/native";
import { configureHostProber, registerHostsFeature } from "../../hosts";
import { configureNotifications, registerSystemFeature, SystemServices } from "../../system";
import { familiesToProbe, DEFAULT_MONO_FONT_STACK, DEFAULT_UI_FONT_STACK } from "../../../ui/appearance/fonts";
import { reportProbe } from "../../../ui/appearance/store";
import { bundledFontRegistry } from "../../../ui/appearance/bundled-fonts";
import { CODE_FONT_CHOICES, UI_FONT_CHOICES } from "../../../ui/appearance/settings";
import { registerSettingsFeature } from "..";
import { webMac } from "./web-mac";

export const ROUTE_KEY = "@hoorse:dev/settings-route";
export const CORE_KEY = "@hoorse:dev/settings-core";
export const NOTIFY_KEY = "@hoorse:dev/settings-notify";
export const STREAM_KEY = "@hoorse:dev/settings-stream";
export const AUTH_KEY = "@hoorse:dev/settings-auth";
export const FONTS_KEY = "@hoorse:dev/settings-fonts";

/** Answers the font probe: the default faces count as installed, and the listed fonts per `installed` (the bundled menus ignore it). */
function reportInstalledFonts(installed: string[]) {
  const results: Record<string, boolean> = {};
  for (const stack of [DEFAULT_UI_FONT_STACK, DEFAULT_MONO_FONT_STACK]) for (const f of familiesToProbe(stack)) results[f] = true;
  for (const choice of [...UI_FONT_CHOICES, ...CODE_FONT_CHOICES]) {
    for (const f of familiesToProbe(choice.stack)) results[f] = installed.includes(f);
  }
  reportProbe(results);
}

/** "box.local" answers as srv_box; "locked.local" wants a password ("secret"); anything else refuses (core's errors). */
configureHostProber(async ({ url, password }) => {
  const host = new URL(url).hostname;
  if (host === "box.local") return { serverId: "srv_box", hostname: "box", version: "0.8.20" };
  if (host === "buildbox.local") return { serverId: "srv_fixture_remote", hostname: "buildbox", version: "0.8.20" };
  if (host === "locked.local") {
    if (password === "secret") return { serverId: "srv_locked", hostname: "locked", version: "0.8.20" };
    const reason = password ? "incorrect_password" : "password_required";
    const message = describeAuthFailure(reason);
    throw new HostProbeError(message, { reason: message, lastError: null, authFailureReason: reason });
  }
  throw new HostProbeError("connect ECONNREFUSED", { reason: "connect ECONNREFUSED", lastError: "connect ECONNREFUSED" });
});

type NotifyMode = "granted" | "default" | "denied" | "unavailable" | "undelivered";
let notifyMode: NotifyMode = "granted";
let asked = false;
const shown: { id: string; title: string; body?: string | null; silent?: boolean }[] = [];
configureNotifications({
  permission: async () =>
    notifyMode === "default" ? (asked ? "granted" : "default") : notifyMode === "undelivered" ? "granted" : notifyMode,
  requestPermission: async () => {
    asked = true;
    return notifyMode === "default" ? "granted" : notifyMode === "undelivered" ? "granted" : notifyMode;
  },
  show: async (options) => {
    if (notifyMode === "undelivered") return false;
    shown.push({ id: options.id, title: options.title, body: options.body, silent: options.silent ?? undefined });
    await Storage.setItem("@hoorse:dev/shown", JSON.stringify(shown));
    return true;
  },
  setBadge: async (count) => {
    await Storage.setItem("@hoorse:dev/badge", String(count ?? 0));
  },
  on: () => () => {},
});

/** A registry over the saved hosts (`core.hosts.v1`), none added: what a test seeds is what shows. */
function savedCore(): Core {
  return createCore({ persist: true, autoConnect: false, includeLocal: true });
}

function registryCore(): Core {
  const core = createCore({ persist: false, autoConnect: false, includeLocal: true });
  void core.registry.addRemote({ label: "Build box", url: "ws://buildbox.local:3737/ws" });
  return core;
}

registerSettingsFeature();
registerHostsFeature();
// On the Mac (the headless runs that play macOS): the fake Mac. On the web (screenshots), over the fixture
// Core only, its stand-in: a real Core there would dial the daemon it reports, from a real browser.
const localDaemon = await loadLocalDaemonNativeModule();

/** Hidden diagnostic for tests: the bundled fonts this app instance registered, in choice-id order. */
function fontRegistryText(): string {
  const entries = Object.entries(bundledFontRegistry())
    .map(([id, family]) => `${id}=${family}`)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .join(",");
  return entries ? `fonts:${entries}` : "fonts:none";
}

function FontRegistryProbe() {
  return (
    <View class="pointer-events-none absolute left-0 top-0 size-px opacity-0" accessibilityElementsHidden>
      <Text testID="settings-font-registry">{fontRegistryText()}</Text>
    </View>
  );
}

function DevRouter(props: { target: Route }) {
  let done = false;
  effect(() => {
    if (done || route().kind === "startup") return;
    done = true;
    untracked(() => navigate(props.target));
  });
  return null;
}

void Promise.all([
  Storage.getItem(ROUTE_KEY),
  Storage.getItem(CORE_KEY),
  Storage.getItem(NOTIFY_KEY),
  Storage.getItem(STREAM_KEY),
  Storage.getItem(AUTH_KEY),
  Storage.getItem(FONTS_KEY),
])
  .catch(() => [null, null, null, null, null, null] as const)
  .then(([rawRoute, coreKind, notify, stream, authHost, fonts]) => {
    if (fonts !== null) {
      try {
        reportInstalledFonts(JSON.parse(fonts) as string[]);
      } catch {
        // a malformed list leaves every font installed
      }
    }
    if (notify === "default" || notify === "denied" || notify === "unavailable" || notify === "undelivered") notifyMode = notify;
    let target: Route = { kind: "settings", page: "appearance" };
    try {
      if (rawRoute) target = JSON.parse(rawRoute) as Route;
    } catch {
      // keep the default
    }
    const core = coreKind === "registry" ? registryCore() : coreKind === "saved" ? savedCore() : createFixtureCore({ streamDelayMs: 1 });
    if (core.fixture) withExtFixtures(core);
    registerSystemFeature({ localDaemon: localDaemon ?? (platform.os === "web" && core.fixture ? webMac() : null), core });
    if (stream && core.fixture) {
      const host = core.host("local");
      const fake = fixtureTransport(core);
      const finishTurn = async () => {
        const session = fake.sessions.get(stream);
        if (!session) return;
        await fake.streamTurn(stream);
        // The daemon sends this separately after the root and its subtree settle.
        if (!session.parentID) {
          const completion = {
            turnId: `fixture-turn:${stream}`,
            notification: {
              title: `Session completed: ${session.title ?? "Session"}`,
              body: "The fixture turn finished.",
              data: { serverId: fake.serverId, sessionID: stream },
            },
          };
          fake.emitCompletion(completion);
          fake.emitCompletion(completion); // A replay of the same turn must not notify twice.
        }
        await Storage.setItem("@hoorse:dev/settings-stream-finished", stream);
      };
      const wait = () => {
        const current = route();
        const atTarget = target.kind === "session"
          ? current.kind === "session" && current.sessionId === target.sessionId
          : current.kind === target.kind;
        if (host?.phase() === "ready" && atTarget) void finishTurn();
        else setTimeout(wait, 10);
      };
      setTimeout(wait, 10);
    }
    if (authHost && coreKind !== "registry" && coreKind !== "saved") {
      // After the fixture's own status changes (buildbox goes offline once synced).
      setTimeout(() => fixtureLink(core, authHost).setAuthFailure("incorrect_password"), 100);
    }
    mount(() => (
      <HoorseApp core={core}>
        <SystemServices />
        <DevRouter target={target} />
        <FontRegistryProbe />
      </HoorseApp>
    ));
  });
