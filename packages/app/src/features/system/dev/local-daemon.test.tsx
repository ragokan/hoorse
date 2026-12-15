// The Mac app's launch and quit with the local daemon (desktop/src/main.ts: `startLocalDaemonIfEnabled`
// at launch, `createQuitLifecycle` on `before-quit`), headless over App.tsx itself and the fake Mac of
// `hoorse-local-daemon` (native/hoorse-local-daemon/src/fake.rs): no real daemon, shell or file is
// touched. Each test relaunches: the first app writes the default desktop settings, the test changes
// the Mac (the setting, a daemon another launcher runs), and the next app starts on it.
//   nsh test -j 1 src/features/system/dev/local-daemon.test.tsx
// The launch/quit wiring only: the adoption, restart and crash decisions are guarded by the pure
// tests in ../local-daemon/local-daemon.test.ts, which this file previously duplicated at the App layer.
import { type App, expect, open, test } from "nsh/test";

const ENTRY = "../../../../App.tsx";
const WINDOW = { platform: "macos" as const, width: 1200, height: 800 };
const MAC = "hoorse-local-daemon";
const HOME = "/Users/fake/.hoorse";

interface Call {
  file: string;
  args: string[];
  path: string | null;
}
const calls = async (app: App) => (await app.fake(MAC, "calls")) as Call[];
const cli = async (app: App) => (await calls(app)).filter((call) => call.file.endsWith("/hoorse"));
const files = async (app: App) => (await app.fake(MAC, "files")) as Record<string, string>;
const running = async (app: App) => (await app.fake(MAC, "running")) as number[];
const lockOf = async (app: App) => JSON.parse((await files(app))[`${HOME}/hoorse.pid`]!) as { pid: number; startedAt: string };

async function appFile(app: App, name: string): Promise<[string, string] | undefined> {
  return Object.entries(await files(app)).find(([path]) => path.endsWith(`/${name}`));
}

/** `read`'s answer once it has one (not undefined or false), within `seconds` (5 s). */
async function until<T>(app: App, read: () => Promise<T | undefined | false>, what: string, seconds = 5): Promise<T> {
  const deadline = Date.now() + seconds * 1_000;
  for (;;) {
    const value = await read();
    if (value !== undefined && value !== false) return value;
    if (Date.now() > deadline) throw new Error(`never happened in ${seconds} s: ${what}`);
    await app.wait(20);
  }
}

async function dispose(app: App, options: { keepMac?: boolean } = {}): Promise<void> {
  if (options.keepMac) {
    await app.fake(MAC, "persist");
    await app.fake(MAC, "clearCalls");
  } else {
    await app.fake(MAC, "reset").catch(() => {});
  }
  app.dispose();
}

/** A first launch on a new Mac, then `setup`, then the relaunch the test checks. */
async function relaunch(setup: (app: App, runWhileOpen: (on: boolean) => Promise<void>) => Promise<void>): Promise<App> {
  const first = await open(ENTRY, WINDOW);
  try {
    const [path, text] = await until(first, () => appFile(first, "desktop-settings.json"), "the default desktop settings");
    await setup(first, async (on) => {
      const document = JSON.parse(text);
      document.settings.daemon.runWhileOpen = on;
      await first.fake(MAC, "writeFile", [path, JSON.stringify(document)]);
    });
  } finally {
    await dispose(first, { keepMac: true });
  }
  return open(ENTRY, WINDOW);
}

async function quit(app: App): Promise<void> {
  await app.quitRequest();
  await app.waitUntil(() => app.quit());
}

test("Run while open on and no daemon: the launch starts it, and quitting stops it by pid and start time", async () => {
  const app = await relaunch(async (_first, runWhileOpen) => runWhileOpen(true));
  try {
    // No Settings, no press: the launch itself starts the daemon, before the app's first frame is quiet
    // (main.ts starts it as the app is ready, alongside the window).
    expect((await cli(app)).map((call) => call.args.slice(0, 2))).toEqual([["daemon", "start"]]);
    const [pid] = await until(app, async () => (await running(app)).length === 1 && (await running(app)), "the daemon started");
    const [shell, start] = await calls(app);
    expect(shell!.file).toBe("/bin/zsh");
    expect(start!.file).toBe("/Users/fake/.local/bin/hoorse");
    expect(start!.args).toEqual(["daemon", "start", "--home", HOME, "--timeout", "60", "--json"]);
    expect(start!.path).toBe("/Users/fake/.local/bin:/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin");
    const lock = await lockOf(app);
    expect(lock.pid).toBe(pid!);
    const [, owner] = await until(app, () => appFile(app, "local-daemon-owner.json"), "the owner record");
    expect(JSON.parse(owner)).toMatchObject({ home: HOME, daemon: { pid: lock.pid, startedAt: lock.startedAt } });

    await quit(app);
    expect((await cli(app)).map((call) => call.args)).toEqual([
      ["daemon", "start", "--home", HOME, "--timeout", "60", "--json"],
      [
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
      ],
    ]);
    expect(await running(app)).toEqual([]);
    expect(await appFile(app, "local-daemon-owner.json")).toBeUndefined();
  } finally {
    await dispose(app);
  }
});
