# Idle wakeups

What the app schedules when idle over five simulated minutes: timer fires, host transport calls and
host-store publications while visible and idle, hidden, and visible with a chat open; and what a
Beta build costs on the Android emulator before and after the History clock fix.

The fixture measurements live in `packages/app/src/app/idle-wakeups.test.tsx` (with
`src/app/testing/idle-wakeups-app.tsx` and `idle-instrument.ts`); the shared client's heartbeat
is measured in `packages/app/src/core/client/tests/idle-heartbeat.test.ts`. Run them from
`packages/app` with `nsh test <file>`.

## Fixture and method

The fixture mounts the real shell (`HoorseApp`), registered features and the Mac app's local
daemon system over `createFixtureCore({ offlineHost: false, now: START })`: one fake host,
connected, with a running background shell (`bun run dev`) on `ses_fx_timeline`.
`idle-instrument.ts` is imported first and wraps `setTimeout` and `setInterval`, counting
fires per kind, delay and caller frames. The fixture transport counts `call` (total and per
endpoint) and `sendHeartbeat`; an effect reading the local host's store signals counts host-store
publications.

The manual clock is paused at `START = 1_800_000_000_000`. Each measured state lets startup
one-shots settle for six seconds, presses `Mark` to clear the counters, steps 300 times by
1,000 ms, and reads the snapshot from `Report`. Stepping a second at a time keeps every interval
of a second or more on time. One-shot `waitForQuiet` fixture stream pacing is excluded from the
logged summary; its `recover` retry timeouts stayed at zero fires.

| State                    | Route and setup                                                                                                                                               |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| visible and idle         | History screen, default filters                                                                                                                               |
| hidden                   | the same History screen after `app.setLifecycle("background")` (through `watchAppState` to `core.setAppState`)                                                |
| visible with a chat open | the `ses_fx_timeline` session; the background work pill is opened after `Mark`, so its running-shell row and `Elapsed` timer are mounted for the five minutes |

The fixture's `FakeTransport.subscribeHeartbeatTick` has no timer of its own and fires only
when a test calls `emitHeartbeatTick`, so its `transport.heartbeats` count is zero. The shared
`DaemonClient` is measured separately on a scripted transport with fake timers: five minutes
connected and visible, then five minutes after `setSuspendDetection(false, { verifyBeforeReconnect: true })`
and `setRouteChecksPaused(true)` (what `HostConnection.setVisible(false)` does to it).

## Counts over five simulated minutes

Timer rows count fires; transport rows count calls. Hidden shows the base commit (`b555fd4` for
T4, `a1a1a21` for T4b) → the fixed worktree, so the changed value is visible in one cell.

| Source                                                               | Kind, period                                | Visible, idle | Hidden (base → fixed) | Visible, chat open |
| -------------------------------------------------------------------- | ------------------------------------------- | ------------- | --------------------- | ------------------ |
| History age clock (`features/history/model.ts`)                      | `interval 300000 ms`                        | 1             | 1 → 0                 | not mounted        |
| Background work elapsed (`features/composer/tracks/background.tsx`)  | `interval 1000 ms`                          | not mounted   | not mounted           | 300                |
| Diff stat status probe (`features/composer/tracks/diff-stat.tsx`)    | `interval 2000 ms`                          | not mounted   | not mounted           | 150                |
| Diff stat backstop (`diff-stat.tsx`)                                 | `interval 300000 ms`                        | not mounted   | not mounted           | 1                  |
| `ownedCheck` (`features/system/local-daemon/local-daemon-native.ts`) | `interval 5000 ms`                          | 60            | 60                    | 60                 |
| Usage minute clock (`features/usage/state.ts`)                       | `timeout 60000 ms` then `interval 60000 ms` | 5 (1 + 4)     | 0                     | 5 (1 + 4)          |
| `core/time.ts` minute clock (left running)                           | `interval 60000 ms`                         | 5             | 5 → 5                 | 5                  |
| Host transport: `GET /api/vcs` (branch labels)                       | calls                                       | 20            | 20 → 0                | 20                 |
| Host transport: `GET /api/vcs/status` (diff pill probe)              | calls                                       | 0             | 0                     | 150                |
| Host transport: `GET /api/vcs/diff` (diff pill backstop)             | calls                                       | 0             | 0                     | 1                  |
| Host store publications                                              | signal writes                               | 0             | 0                     | 0                  |
| Shared client liveness ping (separate test)                          | `10000 ms`                                  | 30            | 30                    | —                  |
| Shared client presence heartbeat ticks (separate test)               | `15000 ms` subscription                     | 20            | 20                    | —                  |

The fixture's measured chat state includes both the `Elapsed` 1 s timer (300 fires) and the
diff-stat pill's 2 s status probe (150 `GET /api/vcs/status` calls) plus its 5-minute backstop
(1 diff read). The visible idle and hidden states mount neither composer track. Store publications
are zero in all three states; the one publication seen before the six-second settle came from a
startup folder-identity timeout.

Hidden made 20 `GET /api/vcs` calls on the base: branch label reads. Each minute `core/time.ts`'s
`nowMinute` updated and re-rendered session rows, `features/sidebar/branch-reader.ts` saw its 5 s
freshness expired, and the four Git folders (aurora, the aurora worktree, harbor and lab) were
read once per minute. T4b gates those reads on data demand: `branch-reader.ts` checks
`appDataActive()` and starts no read while hidden, keeping the last known label, and
`features/sidebar/state.ts` invalidates every host when the app returns so the rows showing
re-read once, at once. Branch events (`vcs.branch.updated`, `plugin.updated`,
`worktree.updated`, `worktree.resolved`, a stream gap) while hidden mark their folders stale
without a read, and the return read picks them up. Hidden now makes 0 `GET /api/vcs` calls and
visible stays at 20. The `core/time.ts` minute clock is left running (5 fires hidden) because
`nowMinute()` has a logic consumer: `core/stores/host-store.ts`'s `sessionIsDone` uses it for the
24-hour idle auto-Done rule.

## What each source does hidden

- **History age clock** (`features/history/model.ts`, `CLOCK_MS = 5 * 60_000`): the only
  UI-only repeating timer found firing hidden. It now runs through `whileAppDataActive`: the
  interval is cleared while the app is hidden, and when demand returns the callback immediately
  sets `now` to `Date.now()` before restarting the interval. The regression test starts the
  clock one minute before the fixture's `archivedFailed` session becomes older than three days,
  hides for five minutes (row still absent and timer fires zero), returns to active (row appears
  at once on the same paused clock), then stays visible for five minutes (timer fires once).
  `refresh()` still renews `now` directly. On the base commit the hidden timer fired once and
  the test failed; visible count is unchanged.
- **Background work elapsed** (`features/composer/tracks/background.tsx`): already fixed on the
  base by commit `aff2613`, with `whileAppDataActive` around the 1 s `Elapsed` timer and its
  existing regression test (`features/composer/dev/tracks.test.tsx`). The live-output poll uses
  `pollWhileAppDataActive` and the background-work retain checks `appDataActive()`; the chat
  measurement shows its 300 visible fires.
- **Diff stat pill** (`features/composer/tracks/diff-stat.tsx`): the 2 s status probe and the
  5 min backstop are gated by data-demand helpers; its existing `tracks.test.tsx` hidden check
  confirms no diff read while hidden. Not touched here.
- **`ownedCheck`** (`features/system/local-daemon/local-daemon-native.ts`, 5 s, 60 fires
  hidden): left running. It is not a view timer: 5 s after `getLocalDaemon()` resolves it calls
  `daemon.checkOwned()`, which reads the lock file of the daemon this app owns and relaunches
  it after a crash with `RELAUNCH_DELAYS_MS = [0, 10s, 60s, 300s]`, `RESTART_GRACE_MS = 15s`
  and `RELAUNCH_STABLE_MS = 10 min`. Pausing it while hidden would leave a crashed local daemon
  down until the window returns. When the app owns no daemon (or a start is in flight),
  `checkOwned` returns without a read, so the interval is a cheap no-op; a possible follow-up is
  to schedule or clear it from ownership changes instead of always ticking.
- **Data-demand pollers** (`app/window/data-demand.ts`): `whileAppDataActive`,
  `pollWhileAppDataActive`, `retainWhileAppDataActive` and `useRetainedRead` already stop
  hidden. They cover composer live output, diff stat, MCP, usage sources and its minute clock,
  machine screen, automations, timeline tool-call details, session notices, new-session drafts,
  local-daemon settings and the side chat. Hidden shows zero fires from them.
- **Usage** (`features/usage/state.ts`, `features/usage/azure-costs.ts`), measured only: the
  minute clock is held under `whileAppDataActive` by `useMinuteClock` (5 fires visible, 1 first
  timeout plus 4 interval; 0 hidden). The Azure 30-minute re-read interval only exists while a
  retained reader holds it (sidebar pinned Azure window) through `useRetainedRead` /
  `retainWhileAppDataActive`; it is not retained in the default fixture, so its count is 0 here,
  and source review confirms it is released while hidden.
- **`core/time.ts` minute clock**: left running, not paused. Its module-level 60 s interval
  starts on the first relative-time read and fires 5 times in every state, including hidden.
  Pausing it while hidden was rejected because `nowMinute()` has a logic consumer:
  `core/stores/host-store.ts`'s `sessionIsDone()` reads it for the 24-hour idle auto-Done rule
  (`IDLE_DONE_AFTER_MS`); its other readers (`SessionRow` timestamps, History rows, timeline
  message timestamps, palette rows, host-settings devices) are display-only. Its hidden minute
  re-renders no longer cause `GET /api/vcs` reads: `branch-reader.ts` gates on
  `appDataActive()`.
- **Branch labels** (`features/sidebar/branch-reader.ts` and its wiring in
  `features/sidebar/state.ts`): reads only while `appDataActive()`; hidden returns the last known
  branch and starts none; `state.ts` invalidates every host on return so the visible rows re-read
  once, at once. The branch events above still mark folders stale while hidden and the return read
  picks them up. Hidden `GET /api/vcs` 20 → 0, visible 20 unchanged; tests in
  `src/app/idle-wakeups.test.tsx` (hidden, return and event cases) and
  `src/features/sidebar/branch-reader.test.ts`.

## Heartbeat and the daemon lease

The 10 s client liveness heartbeat (`LIVENESS_HEARTBEAT_INTERVAL_MS = 10_000` in
`packages/client/src/daemon-client.ts`) sends `{ type: "ping" }` with a 15 s timeout and
reconnects after two misses; its next tick is scheduled in `.finally`, so it keeps its cadence
while hidden. `HostConnection.setVisible(false)` only calls `setSuspendDetection(false)` and
`setRouteChecksPaused(true)`; it does not stop the liveness timer or the 15 s presence heartbeat
subscription (`subscribeHeartbeatTick`). The scripted shared-client test measures 30 pings and 20
presence ticks in five visible minutes and 30 pings and 20 ticks in the next five hidden minutes.

The daemon's application lease (`packages/server/src/server/websocket/physical-socket.ts`,
`APPLICATION_SOCKET_LEASE_MS = 45_000`) is claimed by a parsed `ping` and renewed on every
inbound raw frame in `handleRawMessage` (only while claimed). A sweep every
`APPLICATION_SOCKET_LEASE_CHECK_INTERVAL_MS = 10_000` (only while sockets exist and the server
is accepting connections) closes expired sockets with "Closing physical WebSocket with expired
application lease". So yes: the 10 s liveness ping renews the lease, and a ping on a fresh socket
claims it.

What pausing the heartbeat would change:

- **Lease and reconnect.** After a claim, any inbound frame renews the lease; the 15 s presence
  heartbeat (`client_heartbeat`) is also inbound and keeps a claimed socket alive even if only
  the liveness ping is paused. Pausing all outbound traffic (or a socket claimed before the pause)
  lets the lease expire 45–55 s after the last inbound frame; the daemon closes the socket, and
  unless hidden reconnect is paused too the client reconnects, adding wakeups instead of removing
  them. A fresh socket with pings paused is never claimed (presence frames do not claim), and
  pausing the ping also stops timeout-driven reconnection of a half-open link while hidden.
  Visibility already disables suspend detection and pauses route checks; return re-enables them.
- **Presence and push routing.** Presence is separate from the liveness ping: the daemon keeps a
  client for `PRESENCE_MS = 3 min` from its last heartbeat (`docs/notifications.md`). A fresh
  visible focused heartbeat suppresses push for that session; a fresh desktop heartbeat with
  `completionNotifications` is eligible for OS delivery and recent desktop activity suppresses
  phone push, including when backgrounded. If pausing the ping leaves the socket and presence
  heartbeats alive, routing does not change. If the socket is reaped, or presence is paused too,
  the daemon ignores the client after three minutes: focused-session suppression ends, the
  desktop receives no completion OS notifications, and a backgrounded desktop no longer
  suppresses phone push. Hidden mobile heartbeats keep the last foreground activity, so they do
  not suppress push either way; mobile background reach is by push.
- **Return.** A visibility change sends an immediate presence heartbeat. The liveness timer is
  also what detects an overdue heartbeat after a wake through `reconnectIfSuspended`, though
  suspend detection is disabled while hidden.

**Decision (2026-12-15): the heartbeat is not paused while hidden.** The 15 s presence heartbeats also renew the lease, so pausing the 10 s ping alone saves almost nothing, and pausing every frame lets the lease lapse and costs focused-session push suppression, desktop completion notifications and a backgrounded desktop's suppression of phone push. The proof the user asked for (presence and push routing unchanged) cannot be given for a pause that saves anything.

## Android emulator

Beta package `com.ragokan.hoorse.beta`, versionCode `101000016` (minSdk 26, targetSdk 37),
installed on `emulator-5556` with no host saved: this is the runtime's own boot and idle cost,
not a connected-daemon session. `measure-android.sh` force-stops, launches, prints `wm size`
and `wm density`, sleeps 10 s, then measures 300 s foreground idle and 300 s background idle
(HOME + 5 s). Context switches are summed over every thread from
`cat /proc/<pid>/task/*/status` (`voluntary_ctxt_switches` + `nonvoluntary_ctxt_switches`);
CPU is the process `utime + stime` delta.

| Run                              | Phase            | CPU                        | Context switches total (per s) | Voluntary | Involuntary | Threads |
| -------------------------------- | ---------------- | -------------------------- | ------------------------------ | --------- | ----------- | ------- |
| Before (existing installed Beta) | foreground 300 s | 0 ms/s (0.01% of one core) | 35 (0/s)                       | 34        | 1           | 45      |
| Before                           | background 300 s | 0 ms/s (0.02% of one core) | 60 (0/s)                       | 53        | 7           | 45      |
| After (fixed worktree Beta)      | foreground 300 s | 0 ms/s (0.00% of one core) | 6 (0/s)                        | 6         | 0           | 34      |
| After                            | background 300 s | 0 ms/s (0.00% of one core) | 40 (0/s)                       | 38        | 2           | 34      |

`wm size` and `wm density`: before `Physical size: 1080x2424`, `Physical density: 420`;
after `Physical size: 1080x2424`, `Physical density: 420` (both runs printed the same before and
after the measurement). The after run also printed `TOTAL PSS: 48817`, `TOTAL RSS: 145828`.

The two Android runs are not a controlled A/B of the History timer alone: the before run was the
existing installed Beta (45 threads), while the after run had to be freshly installed after
uninstalling that Beta because its debug signature differed, and the rebuilt APK had no push
config (the build host has no `google-services.json`; 34 threads). Both used the same package,
versionCode, emulator, screen size and no-host setup, but install state, thread set and push
configuration differ. The lower context switches therefore cannot be attributed to the History
fix; both runs are the no-host launch idle path, not History with a host's sessions.

## Checks and limits

Run through the build runner (`rb.sh`) with `RB_NSH=nightly-ec27ee3`:

- `nsh test src/app/idle-wakeups.test.tsx`: base `b555fd4` 2 passed, 2 failed (hidden timer
  fired 1 instead of 0; History age-clock test failed the same assertion); fixed 4 passed.
- T4b: `nsh test src/app/idle-wakeups.test.tsx` on `a1a1a21` 3 passed, 3 failed (hidden
  `GET /api/vcs` 20 instead of 0; return case also 20 hidden reads and the hidden branch change
  showed; the event case made 24 calls hidden instead of 0); fixed 6 passed (hidden 0, visible 20,
  return and event each read the four Git folders once on return). `nsh test
  src/features/sidebar/branch-reader.test.ts`: base 9 passed, 1 failed (hidden stale ask read);
  fixed 10 passed.
- `nsh test src/features/history/model.test.ts`: 3 passed; `nsh test
  src/features/history/dev/history.test.tsx`: 26 passed; `nsh test
  src/features/composer/dev/tracks.test.tsx`: 33 passed; `nsh test
  src/core/client/tests/idle-heartbeat.test.ts`: 1 passed (30/20 pings/ticks visible and
  hidden).
- `nsh check`: pass; `nsh build`: pass; root `bun run lint`: 0 warnings, 0 errors; `bun run
  typecheck`: no type errors (950 files, 6 projects); `bun run format:check`: all matched files
  formatted.
- Android Beta built with `HOORSE_NSH_ALLOW_NO_PUSH=1 scripts/package-mobile.sh android --beta
  --beta-build 16 --device emulator-5556` (debug-signed; no push config). The existing Beta on
  the emulator had a different debug signature, so it was uninstalled and freshly installed
  before the after run; both runs use the same no-host setup. S25 was not touched.

Unverified and out of scope: the fixture runs on a manual clock and the fake transport, not a
live daemon WebSocket; the shared heartbeat is measured on a scripted transport, not against a
real server; the hidden state in the new fixture is the History route (hidden chat behavior for
Elapsed and diff stat is covered by the existing `tracks.test.tsx` checks, not re-measured
here); `ownedCheck`'s always-on 5 s interval is left as a finding rather than changed; the
`core/time.ts` minute clock is left running because `sessionIsDone` reads it for the auto-Done
rule; no heartbeat/lease behavior was changed; Android numbers are from the emulator with no host
saved, not a physical phone or a connected daemon.
