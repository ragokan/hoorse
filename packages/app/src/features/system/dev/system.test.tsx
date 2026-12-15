// Headless tests of the system package's screens and services over the settings dev entry: Settings ›
// Saved hosts › Local daemon (over the fake Mac of `hoorse-local-daemon`, native/hoorse-local-daemon/src/
// fake.rs), Settings › Notifications (a fake NSH Notifications) and the session notifications and Dock
// badge (a fixture turn streamed once the app starts). The launch and the quit of App.tsx itself are
// local-daemon.test.tsx's.
//   nsh test -j 1 src/features/system/dev/system.test.tsx
import { type App, expect, open, test } from "nsh/test";
import { THEME_OPTIONS } from "../../../ui/tokens";

const ENTRY = "../../settings/dev/Entry.tsx";
const WINDOW = { platform: "macos" as const, width: 1200, height: 800 };
const HOSTS = { kind: "settings", page: "hosts" };
const NOTIFICATIONS = { kind: "settings", page: "notifications" };
const at = (route: object, extra: Record<string, string> = {}) => ({
  ...WINDOW,
  storage: { "@hoorse:dev/settings-route": JSON.stringify(route), ...extra },
});
type Shown = { id: string; title: string; body?: string | null; silent?: boolean };
const shown = (app: { storage(): Record<string, string> }): Shown[] => JSON.parse(app.storage()["@hoorse:dev/shown"] ?? "[]");

// ---- the local daemon, over the fake Mac ----------------------------------------------------------

const MAC = "hoorse-local-daemon";
/** The fake Mac's daemon home: its HOME's ~/.hoorse (no HOORSE_HOME in its login shell). */
const HOME = "/Users/fake/.hoorse";
/** The fixture Core's local host, so a daemon with it is the host Settings asks for its addresses. */
const FIXTURE_SERVER_ID = "srv_fixture";

interface Call {
  file: string;
  args: string[];
  path: string | null;
}
const calls = async (app: App) => (await app.fake(MAC, "calls")) as Call[];
const cli = async (app: App) => (await calls(app)).filter((call) => call.file.endsWith("/hoorse"));
const files = async (app: App) => (await app.fake(MAC, "files")) as Record<string, string>;
const running = async (app: App) => (await app.fake(MAC, "running")) as number[];

/** The app's own file named `name` (its data folder, the source's userData), once written. */
async function appFile(app: App, name: string): Promise<[string, string]> {
  const deadline = Date.now() + 5_000;
  for (;;) {
    const found = Object.entries(await files(app)).find(([path]) => path.endsWith(`/${name}`));
    if (found) return found;
    if (Date.now() > deadline) throw new Error(`the app wrote no ${name} in 5 s`);
    await app.wait(20);
  }
}

/**
 * Runs `body` on the app, then disposes of it, also when it fails, on a new Mac (`reset`): the next
 * test's app may share this one's fake (fake.rs).
 */
async function using(started: Promise<App>, body: (app: App) => Promise<void>): Promise<void> {
  const app = await started;
  try {
    await body(app);
  } finally {
    await app.fake(MAC, "reset").catch(() => {});
    app.dispose();
  }
}

/**
 * Starts the app on a Mac `setup` prepared, as a relaunch: the first launch writes the default
 * desktop settings, `setup` changes the Mac (`runWhileOpen` writes the setting), and the next app
 * keeps that Mac (`persist`) with only its own commands in `calls`.
 */
async function openOnMac(
  route: object,
  setup: (app: App, mac: { runWhileOpen(on: boolean): Promise<void> }) => Promise<void>,
): Promise<App> {
  const first = await open(ENTRY, at(HOSTS));
  try {
    const [settingsPath, text] = await appFile(first, "desktop-settings.json");
    await setup(first, {
      async runWhileOpen(on) {
        const document = JSON.parse(text);
        document.settings.daemon.runWhileOpen = on;
        await first.fake(MAC, "writeFile", [settingsPath, JSON.stringify(document)]);
      },
    });
    await first.fake(MAC, "persist");
    await first.fake(MAC, "clearCalls");
  } finally {
    first.dispose();
  }
  return open(ENTRY, at(route));
}

const ownerWritten = async (app: App) => Object.keys(await files(app)).some((path) => path.endsWith("/local-daemon-owner.json"));

test("local daemon: off by default; the launch starts nothing and the section shows only the switch", () =>
  using(open(ENTRY, at(HOSTS)), async (app) => {
    await app.waitFor("id:desktop-local-daemon-switch");
    const [, settings] = await appFile(app, "desktop-settings.json");
    expect(JSON.parse(settings)).toEqual({ version: 1, settings: { notifications: { playSound: true }, daemon: { runWhileOpen: false } } });
    expect(app.texts()).toContain("LOCAL DAEMON");
    expect(app.texts()).toContain("Run the local daemon while Hoorse is open");
    expect(app.texts()).toContain(
      "Hoorse starts the daemon when it opens and stops it when you quit. A daemon started another way keeps running.",
    );
    await app.wait(100);
    expect(app.shows("id:desktop-local-daemon-status")).toBe(false);
    expect(app.count("id:desktop-local-daemon-start")).toBe(0);
    // Only the login shell ran (main.ts ensureLoginShellEnv at launch): no hoorse, no launchctl.
    expect((await calls(app)).map((call) => call.file)).toEqual(["/bin/zsh"]);
    expect(await running(app)).toEqual([]);
    await app.quitRequest();
    await app.waitUntil(() => app.quit());
    expect(await cli(app)).toEqual([]);
  }));

test("local daemon: the switch starts the daemon, recorded as the app's; quit stops it by pid and start time", () =>
  using(open(ENTRY, at(HOSTS)), async (app) => {
    await app.waitFor("id:desktop-local-daemon-switch");
    await app.press("label:Run the local daemon while Hoorse is open");
    await app.waitUntil(() => app.texts().includes("Running on 127.0.0.1:3737, started by Hoorse"));
    const [, settings] = await appFile(app, "desktop-settings.json");
    expect(JSON.parse(settings).settings.daemon.runWhileOpen).toBe(true);
    const [start] = await cli(app);
    expect(start!.file).toBe("/Users/fake/.local/bin/hoorse");
    expect(start!.args).toEqual(["daemon", "start", "--home", HOME, "--timeout", "60", "--json"]);
    // The CLI runs with the login shell's environment, not the app's.
    expect(start!.path).toBe("/Users/fake/.local/bin:/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin");
    const lock = JSON.parse((await files(app))[`${HOME}/hoorse.pid`]!) as { pid: number; startedAt: string };
    const [, owner] = await appFile(app, "local-daemon-owner.json");
    expect(JSON.parse(owner)).toMatchObject({ home: HOME, daemon: { pid: lock.pid, startedAt: lock.startedAt } });
    expect(app.count("id:desktop-local-daemon-start")).toBe(0);
    expect(app.count("id:desktop-local-daemon-external")).toBe(0);

    await app.quitRequest();
    await app.waitUntil(() => app.quit());
    expect((await cli(app))[1]!.args).toEqual([
      "daemon",
      "stop",
      "--home",
      HOME,
      "--expected-pid",
      String(lock.pid),
      "--expected-started-at",
      lock.startedAt,
      "--timeout",
      "15",
      "--json",
    ]);
    expect(await running(app)).toEqual([]);
    expect(await ownerWritten(app)).toBe(false);
  }));

test("local daemon: the service's daemon is used, shows where it listens, and keeps running after quit", () =>
  using(
    openOnMac(HOSTS, async (mac, settings) => {
      const pid = await mac.fake(MAC, "runDaemon", [{ home: HOME, serverId: FIXTURE_SERVER_ID }]);
      await mac.fake(MAC, "setServicePid", [pid]);
      await settings.runWhileOpen(true);
    }),
    async (app) => {
      await app.waitFor("id:desktop-local-daemon-reachable-lan");
      await app.waitFor("id:opencode-service-state");
      // local-opencode-section.tsx: the local daemon's OpenCode service, under Local daemon.
      expect(app.layout("id:opencode-service-section")!.y).toBeGreaterThan(app.layout("id:desktop-local-daemon")!.y);
      expect(app.shows("id:opencode-restart-row")).toBe(false);
      const texts = app.texts();
      expect(texts).toContain("Running, started by the system service");
      expect(texts).toContain("Localhost");
      expect(texts).toContain("192.168.0.20:3737 (en0)");
      expect(texts).toContain("Not listening");
      expect(app.count("id:desktop-local-daemon-start")).toBe(0);
      expect(app.count("id:desktop-local-daemon-external")).toBe(0);
      // launchctl was asked once, for the agent's pid; nothing started.
      expect((await calls(app)).map((call) => (call.file === "/bin/zsh" ? call.file : [call.file, ...call.args].join(" ")))).toEqual([
        "/bin/zsh",
        "launchctl list com.ragokan.hoorse.daemon",
      ]);

      await app.quitRequest();
      await app.waitUntil(() => app.quit());
      expect(await cli(app)).toEqual([]);
      expect((await running(app)).length).toBe(1);
    },
  ));

test("local daemon: someone else's daemon shows the launchd notice and is never stopped", () =>
  using(
    openOnMac(HOSTS, async (mac, settings) => {
      await mac.fake(MAC, "runDaemon", [{ home: HOME, listen: "127.0.0.1:3737" }]);
      await settings.runWhileOpen(true);
    }),
    async (app) => {
      await app.waitFor("id:desktop-local-daemon-external");
      const texts = app.texts();
      expect(texts).toContain("Running on 127.0.0.1:3737, started outside Hoorse");
      expect(texts).toContain("A daemon is already running");
      expect(texts).toContain(
        "It was started outside the app, so Hoorse uses it and never stops it. To run the daemon only while Hoorse is open, turn off its launchd agent in Terminal, which stops its agents, then quit and reopen Hoorse:",
      );
      expect(texts).toContain("launchctl disable gui/$(id -u)/com.ragokan.hoorse.daemon");
      expect(texts).toContain("launchctl bootout gui/$(id -u)/com.ragokan.hoorse.daemon");
      await app.quitRequest();
      await app.waitUntil(() => app.quit());
      expect(await cli(app)).toEqual([]);
      expect((await running(app)).length).toBe(1);
    },
  ));

test("local daemon: a failed start shows its first line; Start tries again", () =>
  using(
    openOnMac(HOSTS, async (mac, settings) => {
      await mac.fake(MAC, "setStartFailure", ["Daemon failed to start (exit 1). Logs: /Users/fake/.hoorse/daemon.log\nline two"]);
      await settings.runWhileOpen(true);
    }),
    async (app) => {
      await app.waitFor("id:desktop-local-daemon-error");
      expect(app.texts()).toContain("Unable to start the daemon");
      expect(app.texts()).toContain("Daemon failed to start (exit 1). Logs: /Users/fake/.hoorse/daemon.log");
      expect(app.texts()).toContain("Not running");
      await app.fake(MAC, "setStartFailure", [null]);
      await app.press("id:desktop-local-daemon-start");
      await app.waitUntil(() => app.texts().includes("Running on 127.0.0.1:3737, started by Hoorse"));
      expect(app.count("id:desktop-local-daemon-error")).toBe(0);
      expect(app.count("id:desktop-local-daemon-start")).toBe(0);
    },
  ));

test("local daemon: without a hoorse binary it says where it looked and runs nothing", () =>
  using(
    openOnMac(HOSTS, async (mac, settings) => {
      await mac.fake(MAC, "setBinaries", [[]]);
      await settings.runWhileOpen(true);
    }),
    async (app) => {
      await app.waitFor("id:desktop-local-daemon-error");
      expect(app.texts()).toContain("Hoorse couldn't find the hoorse binary in ~/.local/bin or on your PATH.");
      expect(await cli(app)).toEqual([]);
    },
  ));

test("local daemon: switched off, the app forgets its daemon, which keeps running after quit", () =>
  using(open(ENTRY, at(HOSTS)), async (app) => {
    await app.waitFor("id:desktop-local-daemon-switch");
    await app.press("label:Run the local daemon while Hoorse is open");
    await app.waitUntil(() => app.texts().includes("Running on 127.0.0.1:3737, started by Hoorse"));
    await app.press("label:Run the local daemon while Hoorse is open");
    // A daemon started another way is shown with the setting off too.
    await app.waitUntil(() => app.texts().includes("Running on 127.0.0.1:3737, started outside Hoorse"));
    expect(app.count("id:desktop-local-daemon-external")).toBe(0);
    expect(await ownerWritten(app)).toBe(false);
    await app.quitRequest();
    await app.waitUntil(() => app.quit());
    expect((await cli(app)).map((call) => call.args[1])).toEqual(["start"]);
    expect((await running(app)).length).toBe(1);
  }));

test("notifications: granted; the test notification is sent with the sound setting", async () => {
  const app = await open(ENTRY, at(NOTIFICATIONS));
  await app.waitFor("id:desktop-notifications-granted");
  expect(app.texts()).toContain("Granted");
  expect(app.count("id:desktop-notifications-permission-detail")).toBe(0);
  expect(app.enabled("id:desktop-notifications-test")).toBe(true);
  await app.press("id:desktop-notifications-play-sound-switch");
  await app.waitUntil(() => app.storage()["@hoorse:system/notifications"] !== undefined);
  expect(JSON.parse(app.storage()["@hoorse:system/notifications"]!).playSound).toBe(false);
  await app.press("id:desktop-notifications-test");
  await app.waitFor("id:desktop-notifications-test-success");
  expect(app.texts()).toContain("Test notification sent");
  expect(shown(app)).toEqual([
    { id: "hoorse-test-notification", title: "Hoorse notification test", body: "If you can see this, desktop notifications work.", silent: true },
  ]);
  app.dispose();
});

test("notifications: not decided yet asks on open", async () => {
  const app = await open(ENTRY, at(NOTIFICATIONS, { "@hoorse:dev/settings-notify": "default" }));
  await app.waitFor("id:desktop-notifications-granted");
  app.dispose();
});

test("notifications: denied explains and disables the test; Refresh asks again", async () => {
  const app = await open(ENTRY, at(NOTIFICATIONS, { "@hoorse:dev/settings-notify": "denied" }));
  await app.waitFor("id:desktop-notifications-permission-detail");
  expect(app.texts()).toContain("Notifications are turned off for Hoorse in System Settings.");
  expect(app.texts()).toContain("Allow notification access before testing");
  expect(app.enabled("id:desktop-notifications-test")).toBe(false);
  await app.press("id:desktop-notifications-refresh");
  await app.waitFor("id:desktop-notifications-permission-detail");
  app.dispose();
});

test("notifications: unsupported says so", async () => {
  const app = await open(ENTRY, at(NOTIFICATIONS, { "@hoorse:dev/settings-notify": "unavailable" }));
  await app.waitFor("id:desktop-notifications-permission-detail");
  expect(app.texts()).toContain("Desktop notifications are not supported on this platform.");
  app.dispose();
});

test("notifications: an undelivered test shows the error", async () => {
  const app = await open(ENTRY, at(NOTIFICATIONS, { "@hoorse:dev/settings-notify": "undelivered" }));
  await app.waitFor("id:desktop-notifications-test");
  await app.press("id:desktop-notifications-test");
  await app.waitFor("id:desktop-notifications-test-error");
  expect(app.texts()).toContain("Notification was not delivered. Check System Settings > Notifications.");
  app.dispose();
});

test("services: a session that completes off screen notifies once; the Dock badge counts", async () => {
  const app = await open(ENTRY, at(NOTIFICATIONS, { "@hoorse:dev/settings-stream": "ses_fx_idle" }));
  await app.waitUntil(() => app.storage()["@hoorse:dev/settings-stream-finished"] === "ses_fx_idle");
  await app.waitUntil(() => shown(app).length > 0);
  const list = shown(app);
  expect(list).toHaveLength(1);
  expect(list[0]!.id).toBe('session:["local","ses_fx_idle","session.execution.succeeded"]');
  // The title is the text the daemon sent in the completion announcement.
  expect(list[0]!.title).toBe("Session completed: Explain the event bus");
  expect(list[0]!.silent).toBe(false);
  expect(Number(app.storage()["@hoorse:dev/badge"] ?? "0") > 0).toBe(true);
  app.dispose();
});

test("services: the session on screen does not notify", async () => {
  const app = await open(
    ENTRY,
    at({ kind: "session", hostId: "local", sessionId: "ses_fx_idle" }, { "@hoorse:dev/settings-stream": "ses_fx_idle" }),
  );
  await app.waitUntil(() => app.storage()["@hoorse:dev/settings-stream-finished"] === "ses_fx_idle");
  expect(shown(app)).toHaveLength(0);
  app.dispose();
});

test("services: a sub-agent's completion belongs to its parent: no notification", async () => {
  const app = await open(ENTRY, at(NOTIFICATIONS, { "@hoorse:dev/settings-stream": "ses_fx_child_running" }));
  await app.waitUntil(() => app.storage()["@hoorse:dev/settings-stream-finished"] === "ses_fx_child_running");
  expect(shown(app)).toHaveLength(0);
  app.dispose();
});

test("Settings › Notifications Granted badge text meets WCAG AA on its pill in every theme", async () => {
  const luminance = (hex: string) =>
    [1, 3, 5]
      .map((offset) => parseInt(hex.slice(offset, offset + 2), 16) / 255)
      .map((value) => (value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4))
      .reduce((sum, value, index) => sum + value * [0.2126, 0.7152, 0.0722][index]!, 0);
  const contrast = (a: string, b: string) => {
    const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
    return (hi! + 0.05) / (lo! + 0.05);
  };
  const hex = (color: string) => color.slice(0, 7).toLowerCase();
  for (const option of THEME_OPTIONS) {
    const base = at(NOTIFICATIONS);
    const app = await open(ENTRY, {
      ...base,
      width: 1280,
      height: 800,
      storage: { ...base.storage, "@hoorse:app-settings": JSON.stringify({ theme: option.name }) },
    });
    await app.waitFor("id:desktop-notifications-granted");
    const span = app.spanStyle("id:desktop-notifications-granted >> text:Granted");
    const background = app.viewStyle("id:desktop-notifications-granted")!.backgroundColor!;
    expect([option.name, contrast(hex(span.color), hex(background)) >= 4.5]).toEqual([option.name, true]);
    app.dispose();
  }
});
