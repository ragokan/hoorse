# QA

Show that the requested behavior works, adjacent behavior still works, and the evidence covers
the platforms and runtime boundaries the change affects.

## Evidence

Record the app, daemon and plugin revisions, the native OpenCode version, commands, exit codes
and relevant output. For UI checks, identify the export or installed artifact you ran.
Save screenshots or video of loading, failure and recovery states, and inspect them yourself.
Keep raw logs beside an agent's summary. Redact credentials and private code.

A bug fix needs a check that fails on the old code for the reported reason. A feature needs a
check through its public interface. Mocking the boundary under repair does not verify it.
See [testing.md](testing.md) for runners, isolation and the [CI gate](testing.md#ci).

## Runtime boundaries

| Change                                     | Evidence needed                                                                                            |
| ------------------------------------------ | ---------------------------------------------------------------------------------------------------------- |
| Store, subscriptions, routing or reconnect | Real daemon plus isolated OpenCode, event/read counts, gap/reset/disconnect behavior                       |
| Plugin policy, delegation or native data   | Composed plugin on the harness service; fake model for a scripted turn                                     |
| Account integration                        | Isolated broker/API tests, then authorized native integration QA; state what real sign-in remains untested |
| UI                                         | App fixture with real transport, visible success/error/retry states and inspected screenshots              |
| Native view, permissions or lifecycle      | Rebuilt native app on the affected device; browser evidence is insufficient                                |
| Packaging or service launch                | Built artifact on its target OS, installed service environment and post-start checks                       |

Check [service mode/version behavior](opencode.md), [host identity and connections](connected-hosts.md),
[admission](security.md) and
[wire compatibility](protocol-compatibility.md) when the change crosses them. A fake model verifies
the runtime path without authenticating a user's account; it does not prove a real model integration.

## UI and performance

Use [design.md](design.md) as the visual reference. Exercise first load, slow responses and nearby
surfaces, not only a warm successful flow. Session-list work also affects children, archive and
navigation. For Git-related changes, check worktrees and the diff-stat pill where present.

For a hot path, include before/after measurements at the same viewport and workload. Distinguish
transport latency, app-side work and native layout/paint. [development.md](development.md#logs-and-profiling)
owns profiling setup. Native text, iPad rotation, keyboard and background/resume need device checks.

## Platform coverage

Record what you ran:

| Target                  | Covered | Build / device / limits |
| ----------------------- | ------- | ----------------------- |
| macOS daemon + OpenCode |         |                         |
| Packaged macOS app      |         |                         |
| iPad                    |         |                         |
| Android phone           |         |                         |

Record any browser-harness runs separately as development/test evidence, not as coverage
of a shipped browser app.

A simulator install does not prove an unlocked physical device's interaction. Use [android.md](android.md) and the NSH app's device tests
(`packages/app/scripts/device-test.sh`), then list remaining native/packaged/deployed checks explicitly.

## Recipes

- Diagnose native replay, authoritative page application and measured row visibility separately.
  A ready transcript with zero rows may never have requested a page: compare replay cursor and
  selected page before changing placement. A missing measurement does not prove an offscreen row;
  a nondestructive placement fixture does not explain a production socket close or a blank that
  clears on swipe. See [timeline sync](timeline-sync.md#changing-demand-on-a-live-stream)
  and [stream disclosures](agent-stream-disclosure.md).
- For reconnect QA, control the clock and hold the handshake across both wake signals. Assert dial
  counts, not route changes. Open the saved session inside passive backoff; for probe handoff, close
  its admitted socket and refocus inside the same one-second retry window. Check a second project
  draft during cooldown.
- For refusal QA, let the previous opening paint first so a retap starts a new attempt. Test the
  first refusal before and after the wait deadline; read Logs through a healthy host and expect
  one wait report in either case. Replay focus on the rendered route without reopening it or
  changing visibility, with production problem reporting enabled. Session-open and resume own
  wait reports; focus can add connection evidence. A healthy startup can still warn about
  content under CI contention.
- For resume QA, connect the peer before backgrounding and drop it while suspended. Compare the
  folder and correlated-outage controls with base before changing attribution.
- When one open chat costs far more data than another, compare their folders before their
  transcripts: the composer's diff-stat pill reads the folder's Git state while the chat shows, and
  a large uncommitted change made an idle chat cost a phone 10–15 MB a minute
  ([file observation](file-observation.md#git)). Count native reads and response bytes per
  route before blaming the transcript sync.
- Verify recovery through a working user action and a client reload. Restored files alone missed a
  stale folder error in the mounted session screen. For failed Create, edit and retry in the same
  mounted form before reloading; a relaunch can hide stale view state.
- For Android connection QA, measure WebSocket upgrade and hello as separate milestones, then
  check the Connections row. A TCP accept does not prove hello, and requesting close does not
  prove a pending dial cannot complete. Observe the old attempt as well as its replacement.
- History ancestry tests must cross the active/archive boundary as well as remove a parent; an
  archive-list root alone does not prove an orphan ([History](history.md)).
- For sidebar filter races, record row identities and their groups before releasing the held
  replies. A settled screenshot cannot detect a row that was briefly visible or in the wrong group.
- For routing races, gate the pending native reply and assert the destination before releasing it;
  a fast retry hides the failing order.
- Before changing permission defaults, cycle the presets in the launcher and in an existing
  session: the launcher keeps its draft through a full cycle and a Custom override advances to Ask.
  Check native child-session inheritance against explicit Agent restrictions
  ([tool authority](permissions.md#tool-authority)).
- Correlate a remote Mac's `pmset -g log` with its daemon's listen and accept times before timing
  recovery. An app-owned daemon can be shut down before clamshell sleep; a maintenance wake then
  does not reopen its listener.
- For Command Center QA, verify that typing works immediately on first open and that the initial
  rows appear; do not wait for the editor to settle before typing. See the
  [keyboard measurement recipe](keyboard-shortcuts.md#command-center).
- For compact launch QA, open a chat to save it, exit the process, then start from the launcher.
  A deep link skips startup routing; warm wake only tests the live drawer. Observe resume before
  judging the drawer on wake.
- For sidebar reading-position regressions, measure the same row relative to the scroll viewport.
  The absolute scroll offset can change when a remount brings in different history or row sizes.
  Drag the desktop scrollbar itself; transcript viewport input is not a substitute. Use a diagonal
  wheel gesture with real horizontal movement over both nested output and the plain transcript. A
  purely horizontal gesture misses arbitration triggered by a small vertical delta. Observe delivery
  or its effect before the next input. Cover Shift+Space at the upward history boundary.
- The app's chat cache envelope belongs to its build: the first launch after installing another
  variant discards it and snapshots the host again. Give each variant of a phone A/B a warm-up
  launch before the measured one.
- Follow [QA](qa.md) for evidence at the native and installed-artifact boundaries. Screenshots
  do not demonstrate gestures, keyboard handling or first paint. Reload to prove persistence;
  count requests and response bytes in resume QA.
- Keep network-failure work in isolated fixtures; [ad-hoc testing](ad-hoc-daemon-testing.md)
  owns service isolation.
- For timing-sensitive QA, prefer hardware or accessibility presses: `cua-driver` pixel clicks and
  drags through 0.73.7 can put a click-group ID in the `CGEvent` timestamp
  ([trycua/cua#7292](https://github.com/trycua/cua/issues/7292)).
- A test draft typed into the installed beta comes back at its next launch. Clear it before you quit.

## Driving devices

- Save NSH `app.screenshot` captures under git-ignored `packages/app/artifacts/`, outside runner
  output cleanup. Copy retained evidence out before pruning the worktree. For compact sheets, assert
  they are in the viewport before capturing.
- A `*.screens.test.*` file needs a real platform to save pictures. Headless, a `shot` from `createShot`
  (`packages/app/src/testing/screenshot.ts`) skips the capture and the test passes with nothing saved, so look for the
  files; a direct `app.screenshot` fails with "a screenshot needs a real platform". Through `rb.sh`, use
  `nsh test --target web --browser` with Playwright's
  `~/Library/Caches/ms-playwright/chromium_headless_shell-<n>/chrome-headless-shell-mac-arm64/chrome-headless-shell`, or
  `--target macos` (a GUI slot). The web target refuses `platform: "android"` and `"ios"`: draw a phone frame with
  the default platform at 390×844. Create the `artifacts/<dir>` the test saves to first (git-ignored, so not mirrored, and
  `screenshot` does not create it) and `--pull` the frames. Compare two trees' frames byte for byte, then with `readPng`
  (`features/timeline/dev/png.ts`).
- On a physical Android phone, wireless debugging's displayed port changes whenever debugging is
  enabled. `adb mdns services` can miss it; `dns-sd -L <instance> _adb-tls-connect._tcp local.`
  gives its `host:port` while both are on the LAN. An app launched on a locked phone starts its
  JavaScript behind the lock screen but doesn't connect until it is unlocked. Mobile data disables
  wireless debugging: use USB or ask rather than retrying a stale port. When `adb connect` fails
  while `nc` reaches the advertised port, and keeps failing after the owner re-approves debugging,
  the phone has dropped this Mac's pairing: ask for a pairing code, find the pairing port with
  `adb mdns services` or `dns-sd -B _adb-tls-pairing._tcp local.`, and run
  `adb pair <ip>:<port> <code>` while the dialog stays open. Samsung Auto Blocker turns itself back
  on about every 30 minutes and cuts ADB; its owner turns it off by hand, so plan phone steps as
  short bursts and never change it yourself.
- If wireless adb reports "No route to host" while `nc` reaches the same port, check macOS Local
  Network permission: ask the owner to clear stacked alerts and grant access, then start a fresh adb
  server. Don't kill a shared server while another agent holds a device. Use a free private port,
  for example `adb -P 5038 start-server`, a few seconds' wait, then `adb -P 5038 connect <ip>:<port>`. Pass the port with `-P`:
  `ANDROID_ADB_SERVER_PORT` failed with a protocol fault (2026-12-23).
- Typing into a form over adb: hide the keyboard before tapping the next field (`KEYCODE_BACK` only
  while `dumpsys input_method` shows `mInputShown=true`). A tap under the keyboard lands on a key, and
  the next `input text` goes into the previous field; that once put a secret into a visible field.
  `uiautomator dump` can return the notification shade instead of the app, and fails with "could not
  get idle state" while Hoorse animates a running session; take coordinates from a screenshot then.
- Agents share a physical phone through a lock file. A launcher or NSH in front means the phone
  is free; a call, Hoorse or any other app in front means its owner is using it, so wait. Press Home
  at the end of each run, unless told to stop; then send no more input.
- On a physical iPad, drive it only for QA you were asked to do. No UI driver survives for it;
  enabling UI Automation needs the owner's Touch ID. With an XCUITest driver, set its target before
  querying a different app (a query against a background target can end the run) and remove the
  temporary runner after QA. XCTest coordinate offsets start at the app window's origin; resizing an
  iPad simulator window makes accessibility frames global while offsets stay window-relative. Verify
  the draft is empty after clearing; use the native Select All editing menu for a multiline fixture.
- If every host times out on the iPad, check VPN connectivity from a Mac (for example `tailscale
  ping <iPad>`). A VPN has stalled while its app still showed Connected; don't diagnose that as app
  transport failure.
- App storage copies contain saved host passwords. Keep them private and delete them after
  inspection. Don't reset all storage to clear a session-cache problem.
- For background/resume diagnosis, record Activity or root identity as well as PID: an Activity can
  be replaced inside the same process. Use the [daemon deploy recovery check](../UPDATE.md#deploy-a-daemon)
  and [timeline synchronization](timeline-sync.md#resuming-after-a-disconnect) for logical leases
  versus wire-subscription lifetime.
- [Android](android.md) owns dev routing and isolated app storage; the [app guide](../packages/app/AGENTS.md)
  points to the mobile build and QA contract; [UPDATE.md](../UPDATE.md) owns installs and profile renewal.
- `nsh test --target web` takes only desktop platforms, so a phone-width frame is `platform: "macos"` at
  390 pt: the compact layout follows the width. A build host may have no Chrome; pass `--browser` a Playwright
  `chrome-headless-shell`.
