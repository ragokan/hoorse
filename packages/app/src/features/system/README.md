# System

The local daemon the Mac app runs while it is open (`local-daemon/`), session notifications and the Dock
badge, and Settings › Notifications.

```ts
registerSystemFeature(options?: { localDaemon?: LocalDaemonSystem | null; core?: Core }): () => void
```

`registerSystemFeature` registers:

- Settings › Notifications;
- the background service (`registerService`): session notifications and the Dock badge;
- the app-wide add host dialogs (`registerOverlay(<AddHostDialogs global />)`), so `openAddHost()` works
  outside settings;
- given `localDaemon` (the Mac app's `hoorse-local-daemon` nshm, `loadNativeModules()`; the fake Mac in
  headless runs), the local daemon (`installLocalDaemon`, below). App.tsx passes it through
  `registerFeatures(core, { localDaemon })`; the fixture and live dev apps pass none and never start or stop a
  daemon.

## The local daemon (`local-daemon/`)

The desktop's local-daemon management, for the one-process daemon (the app and the
`hoorse` binary ship together). Settings › Saved hosts › Local daemon has the switch "Run the local daemon while Hoorse is open"
(`daemon.runWhileOpen`, default off, in `desktop-settings.json` in the app's own data folder). With it on:

- **Launch** (main.ts): `installLocalDaemon` runs as App.tsx registers the features, before the first frame.
  It reads the login shell's environment (`ensureLoginShellEnv`), resolves the daemon's home
  (`HOORSE_HOME`, else `~/.hoorse`), and `startLocalDaemonIfEnabled()` starts the daemon
  (`hoorse daemon start --home H --timeout 60 --json`, the `hoorse` in `~/.local/bin` or on the login PATH)
  or adopts one already running there: its own from an earlier launch (the owner record), the launchd
  agent's ("service", `launchctl list com.ragokan.hoorse.daemon`), or anyone else's ("other").
- **The host**: the listener (`local-daemon-listener.ts`) writes each status main pushes, and when the
  daemon is running it retries the local host now (`retryLocalDaemonHost`): Core's local host follows the
  lock in the same home (`setLocalDaemonHome`), so it dials as soon as the daemon it started listens.
- **Quit** (main.ts `before-quit` + daemon/quit-lifecycle.ts): src/app's `onQuitRequest` holds the quit while this
  app may own the daemon (`mayOwnLocalDaemon`), closes the local daemon's connections, and runs
  `stopOwned()`: `hoorse daemon stop --home H --expected-pid P --expected-started-at T --timeout 15 --json`,
  only for the daemon this app started, by the lock's pid and start time. The service's and anyone
  else's daemon keep running. Switching the setting off forgets the app's daemon (it keeps running).
- **Restarts**: a restart replaces the daemon process. Its successor takes the lock over with a new
  pid and keeps the launch's `startedAt`, so the app tells its own daemon from another launcher's by
  `startedAt` alone (`ownsLock`), follows the successor, records its pid and stops it on quit.
- **Crashes** (`checkOwned`): while the app is open, every 5 s it reads the lock of the daemon it
  started, alive or not (`readDaemonLock`). A lock left behind with its endpoint is a crash, and the app
  starts the daemon again; one without an endpoint is a restart in flight, which gets 15 s for its successor
  first. Crashes that follow a relaunch wait 10 s, 1 min, then 5 min (back to none after 10 min up). A
  removed lock is a stop and another `startedAt` another launch's daemon: both are left alone.
- **Ownership** is kept in `local-daemon-owner.json` (0600) in this app's data folder, never Hoorse.app's
  (`~/Library/Application Support/Hoorse`), so nsh never claims a daemon Hoorse.app started.

What the controller needs of the Mac (processes, files, `kill(pid, 0)`, uptime, the login shell) is the
`hoorse-local-daemon` nshm (native/hoorse-local-daemon, src/core/native/README.md): NSH has no
`child_process`. Headless runs get its fake Mac (`app.fake("hoorse-local-daemon", …)`, fake.rs), never a
real process.

`local-daemon.ts` is the controller, `local-daemon-native.ts` its bridge to the nshm and `desktop-settings.ts` the switch. The boot rule and the start/stop arguments are in `packages/protocol/src/local-daemon.ts`.
Launch and quit are wired from `../index.tsx` (`installLocalDaemon`) and src/app's `lifecycle/quit.ts`.

On NSH (no Node, no Electron process):

- The login shell prints `printf '%s' MARK; /usr/bin/env -0; printf '%s' MARK`. `env -0` keeps values with newlines
  whole; the markers, attempts (`-i -l -c`, then `-l -c`; tcsh with argv0 `-tcsh`) and timeouts are fixed in
  `login-shell-env.ts`. A failed attempt logs one warning.
- No IPC: the section calls `local-daemon-native.ts` directly, and the status push is a listener set
  (`onLocalDaemonStatus`).
- Quit: NSH's `Application.on("quitRequest")` takes `before-quit`'s place; `setQuitRequestOptions({ system:
  true })` brings log out and shut down to it, as main.ts quits on powerMonitor's `shutdown`. There are no
  window caches to flush, and an NSH app gets no SIGHUP, SIGINT or SIGTERM, so `registerExternalQuitSignals`
  isn't used.
- The listener retries the local host whatever serverId it knows: "This computer" is found by its saved
  serverId, which Core's local host learns only once it connects.

- **Notifications**: each host's attention events (core's `readSessionAttention`) become core's
  `host.sessionNotification(attention)`: the title, and a completion's body is the run's reply
  (`completionPreview`). It skips the session on screen while the app is actively visible
  (`appActivelyVisible()` and the session route, checked again once the copy is built), a sub-agent's
  completion or failure, and repeats (by event id). Pressing a notification opens its session. The Dock badge
  counts sessions in attention, needs input, usage limited or failed. Attention waits (reads running) while the
  session or a descendant on its host still works: busy or retrying, or owning a running background job
  ("fully done or needs you"); input, failure and usage limit never wait. "Play sound" is stored in
  `@hoorse:system/notifications`. The page asks for permission when it opens if nothing has been decided.
- **Deep links** (`hoorse://`): the app shell handles them (`ShellServices` → `openSessionDeepLink`); nothing is needed here.

## Testing

Run a file with `nsh test <file>` from `packages/app`; [testing](../../../../../docs/testing.md) owns the runners.

- The local daemon is tested headless over the fake Mac (`app.fake("hoorse-local-daemon", …)`): no real process, file or
  daemon. `dev/local-daemon.test.tsx` runs over App.tsx itself, so a launch start or a quit stop removed from
  `installLocalDaemon` fails it; `dev/system.test.tsx` runs the settings entry. `cargo test` in
  native/hoorse-local-daemon covers the nshm.
- Tests never run real notifications (`configureNotifications`).
- Under `--target web`, `settings/dev/web-mac.ts` stands in for the fake Mac.

## Gaps

- **iOS and Android** show no session notifications or badge of their own: `localSessionNotifications()`
  is the desktop app only (desktop/session-notifications.ts is a no-op there, os-notifications.ts returns early,
  MacDockBadgeSync renders nothing). Android's come from the host as push (`src/features/push`).
- **iOS, Android and the web** have no local daemon (the Mac app only).

- NSH notifications are `unavailable` in `nsh run`'s unbundled host; they work in a bundled app.
- The local daemon isn't checked against a real `hoorse` headless (the fake Mac answers): the launch-to-listen
  time, the host connecting once the daemon listens, and a real `hoorse daemon stop` on quit are for a run of
  the bundled app (README "Checking it on a Mac" below).

## Checking it on a Mac

Only on a Mac where it is fine to stop and start the daemon. With the daemon stopped, turn on Settings ›
Saved hosts › Local daemon › "Run the local daemon while Hoorse is open", quit and reopen: "Running on …,
started by Hoorse", the local host connects, and `~/Library/Application Support/<nsh app>/local-daemon-owner.json`
names the daemon's pid. Quit: `hoorse daemon status` says stopped. With the launchd agent's daemon running
instead, the section says "started by the system service" and quitting leaves it running.