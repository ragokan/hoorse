# Update

Ship a matched Hoorse app, daemon and plugin release. OpenCode is installed separately and keeps its
own update policy. The [runtime/version contract](docs/opencode.md) and
[compatibility boundary](docs/protocol-compatibility.md) apply. [STATUS.md](STATUS.md) records the
release state; [MEMORY.md](MEMORY.md) owns working agreements. Machine-specific notes (hosts,
devices, signing accounts) are not in this repo: they live in `~/.config/hoorse/machines.md`.

Prepare every artifact from the same frozen merged head. You may prebuild while
[CI](docs/testing.md#ci) runs on the candidate; install only after CI passes on that exact head and
independent review passes. Keep QA and artifacts tied to their source SHAs, and keep running
production daemons until the reviewed installation step. Apply the
[host permission default](docs/permissions.md#tool-authority) and check retained explicit choices
and delegated Agent policy.

## Order of work

A release touches up to four hosts: a build host, the machines that run OpenCode and Hoorse, the
host that serves the Claude pool (if any), and the devices. Do not assume a path or credential from
one host exists on another. A host that serves the [Claude pool](docs/accounts.md#remote-pool-host)
serves every other host, so every plugin move and cc-proxy build reaches it too, its OpenCode
restarts first, and restarting it interrupts Claude turns everywhere: include their activity in its
window.

1. Freeze the release tree, keep its version fixed, date its changelog and wait for a `pass`
   [`result-full`](docs/testing.md#reading-a-result) from `bun scripts/ci-local.ts --full <sha>` on that
   exact commit. [QA](docs/qa.md) owns required evidence and platform coverage. Once frozen, queue
   later reviewed branches for the next release. A source change creates a new candidate: repeat
   exact-head CI and the artifact builds. Move a live checkout only to an exact green commit.
2. Build the selected artifacts from that tree using the [shared-machine priority](docs/testing.md#shared-machine). The
   gate and the builds may run side by side; nothing is installed before both pass.
   Each host loads oc-plugin from its own live checkout at the release commit
   ([plugin checkout](#plugin-checkout)); build [cc-proxy](#build-cc-proxy) from a separate clone.
   Keep hashes, signatures, logs, the previous release set and manager/config backups, and record
   each host's live checkout SHA.
3. Install the release on one machine first, note its version in the release evidence and let the maintainer try
   it there as [Hoorse Beta](#hoorse-beta). The other machines and the devices follow only after the
   maintainer accepts it.
4. Prepare and review the [execution plan](#deployment-execution). A release that stops OpenCode gets
   one stop per machine for its native runtime, plugin and cc-proxy changes. Verify native readiness
   before refreshing Hoorse. An app connects only to a daemon of its own release
   ([compatibility](docs/protocol-compatibility.md)), so a staggered rollout cuts updated apps off from
   hosts not yet updated.
5. Check [daemon/native readiness](#deploy-a-daemon) and the packaged clients in each phase. For
   [peer-message](docs/agent-lifecycle.md#peer-messages) changes, open both sender and receiver from
   compact rows across two projects on one host with the live checkout's plugin (it owns receipts and
   wakes).
   For catalog changes, check the picker and old sessions with [historical project IDs](docs/data-model.md#plugin-storage),
   edit a displayed name and clear an inherited name. Check Open project on a native-fallback host
   with an empty hidden list. For replay changes, cold-open a cached chat while a tool is running;
   induce a delay and look for [slow-path diagnostics](docs/diagnostics-log.md#interpreting-raw-diagnostics)
   in Settings → Logs. Keep phone notification/reconnect evidence separate from the isolated Debug
   dock fixture. Use a matched release build for startup timing; record installed versions and
   limits with the release evidence. Source and simulator passes do not prove installed behavior.

When a pool host runs a separate remote pool listener, clients keep `remotePool` and
`secrets/pool-key` in their pool roots. After a client's restart, `cc-proxy doctor` must report
`remote` ok and nothing may listen on the local pool port. After the pool host's window, require
`cc-proxy doctor` to pass in its GUI session, the remote listener to be up on its configured
addresses, and a Claude turn from a client to pass before proceeding. Compare pool quota by account
count, not client-specific hashes.

## Hoorse Beta

Every release ships Hoorse Beta too ([AGENTS.md](CLAUDE.md#critical-rules)): at release, build the
beta from the release's commit so it is that version, then build it from `beta/<next version>` as
work lands. It is a second app beside Hoorse:

|                            | Hoorse                                 | Hoorse Beta                                                                |
| -------------------------- | -------------------------------------- | -------------------------------------------------------------------------- |
| App ID (Mac, iOS, Android) | `com.ragokan.hoorse`                   | `com.ragokan.hoorse.beta`                                                  |
| Name, window title, icon   | Hoorse                                 | Hoorse Beta, the horse on azure                                            |
| Mac data folder            | `~/Library/Application Support/Hoorse` | `~/Library/Application Support/Hoorse Beta` (settings, window state, logs) |
| Keychain service           | `hoorse`                               | `hoorse-beta`                                                              |
| URL scheme                 | `hoorse`                               | `hoorse-beta`                                                              |
| CLI and daemon home        | `hoorse`, `~/.hoorse`                  | `hoorse-beta`, `~/.hoorse-beta`                                            |
| Daemon port                | `3737`                                 | `3738`, on `127.0.0.1` only                                                |
| Version, build             | the release (0.1.14: `101140999`)      | the release's version, `1011400NN` (beta 1 of 0.1.14: `101140001`)         |

A release's build ends in 999. A rebuild of the same version counts up from there (0.1.7 went to `101071000`), because Android
and the install kits replace an app only with a higher build.

Both are signed with the same identities (see [Sign the Mac builds](#sign-the-mac-builds)), so the
beta is a different program to the Keychain and needs its own "Always Allow" on the first launch. On
the Mac, the beta runs its bundled `hoorse-beta` CLI and a local daemon on `127.0.0.1:3738`, with no
password: no phone or other machine can pair with it. Its PID lock and log live in `~/.hoorse-beta`.
Its first `config.json` is made from production's (`packages/server/src/server/beta-config.ts`), which
it only reads. It recognizes `com.ragokan.hoorse.daemon.beta` as its own launchd label but registers no
job. It shares the existing OpenCode service in external mode and stops only the beta daemon it
started. Both apps notify (a host both are connected to notifies twice) and each asks for
notification permission itself.

Packaging, from `packages/app`: `scripts/package-macos.sh --beta [--beta-build N]`,
`scripts/package-mobile.sh android --beta [--beta-build N]` and
`scripts/package-mobile.sh ios-device --beta [--beta-build N] [--no-sign]`.
`scripts/channel.mjs beta` makes the beta's manifest from `nsh.json` at package time (the identity keys
above; nothing else differs and no second manifest is kept). The beta's channel at run time is its
data folder's name (`src/core/native/app-channel.ts`), which names the Keychain services too. A release's
stamp commit ("Hoorse X.Y.Z: version X.Y.Z", on its last Beta) moves `BETA_TRAIN_VERSION` there with the version, so
the Betas on `beta/<version>` before it carry the previous release's version and only their build moves (Beta 42 of
0.1.3 was 0.1.2, build `101020042`). Mac and iOS icons: Icon Composer documents, `assets/images/beta/macos/AppIcon.icon`
and `assets/images/beta/ios/AppIcon.icon`, which `nsh package` compiles with Xcode's `actool` (the packaging host needs
Xcode). Android keeps Hoorse's foreground on an azure (`#3B82F6`) adaptive background. The vector masters of every icon
are in `assets/images/source/`.

The beta's icon stays blue in light and dark; Tinted and Clear are the system's. A single image is not enough: a Mac or
iPad whose icon style is Dark (on the Mac `defaults read -g AppleIconAppearanceTheme` = `RegularDark`) draws an icon
with no dark variant of its own on a black tile. So each `icon.json` gives the same colour for light and dark in
`fill-specializations`, and has no top-level `fill`: with one, `actool` drops the dark entry and draws the system's
dark gradient. There are two documents because the iOS mark is larger than the
Mac's, and one document places its layer the same on both. Each holds its own copy of the mark. `node --test scripts/channel.test.mjs` checks all of this.

`package-macos.sh --beta` builds the bundled `hoorse-beta` with the CI Bun for `scripts/bun-version.txt`
(`~/.cache/hoorse/tools/bun-<version>/bun`; it stops when that is missing), AOT with bounds-check hardening, and puts the AOT
`claude-launcher` beside it in `Contents/MacOS`. `--sign-only` signs it as
`com.ragokan.hoorse.claude-launcher.beta` with the daemon's entitlements.
The oc-plugin runs `claude-launcher` as the launcher of every Claude launch. It falls back to its source when the
binary is missing or was built from other launcher source than the checkout the plugin loads
([plugin README](packages/oc-plugin/README.md#claude-launcher-binary)). The cc-proxy pin is part of that source: a release that
moves it needs the new launcher wherever a plugin checkout moves, Trustme's own included ([Claude launcher](docs/trustme.md#claude-launcher)).

A host with no signing keys builds with `package-macos.sh --beta --no-sign` (the APK is debug-signed; the
iPad's `.app` is unsigned with `ios-device --beta --no-sign`) and a host that holds the keys finishes:
`package-macos.sh --sign-only <app>`; for the APK `zipalign` and `apksigner` with the release key, as
for the release APK; for the iPad the team's wildcard development profile and the Apple Development
identity, with an `application-identifier` of `<team>.com.ragokan.hoorse.beta` and its own keychain
access group only, then `xcrun devicectl device install app` (the iPad must be unlocked; the beta
installs beside Hoorse and never replaces it). The Firebase config file holds an Android client for
`com.ragokan.hoorse.beta` beside Hoorse's, and the beta's APK takes its own; a file without it fails the
build. Beta push is unverified until tested on a device.

## Trustme

Trustme is the household's app: a third build of Hoorse's code, with its own identity, against its own daemon and
OpenCode on one host ([Trustme](docs/trustme.md)). It is built from the same commit as Hoorse and the beta, with Hoorse's
version and build, or the beta train's (`--beta-build N`) while the household runs it from the beta.

|                            | Trustme                                                                                                                  |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| App ID (Mac, iOS, Android) | `com.ragokan.trustme.nsh`, the earlier Trustme app's: Android installs over it only when the signing certificate matches |
| Name, window title, icon   | Trustme, the white looped "t" on blue `#1A73E8`                                                                          |
| Mac data folder            | `~/Library/Application Support/Trustme`                                                                                  |
| Keychain service           | `hoorse-trustme`                                                                                                         |
| URL scheme                 | `trustme`                                                                                                                |
| Daemon home and port       | `~/.trustme/daemon`, `3739`                                                                                              |

`scripts/channel.mjs trustme` makes its manifest from `nsh.json`, including the `hoorse-trustme` resolve condition that
puts `src/trustme/` in the bundle. `node scripts/channel-icons.mjs trustme` renders its PNGs into `assets/images/trustme/`
from `assets/images/source/trustme-mark.svg` (macOS: it uses `sips`). Android notification resources also have a
Trustme pair, `ext/hoorse-push/android/libs/trustme-push-res.aar` (white looped t, `#1A73E8`): it defines the same
`notification_icon` / `notification_icon_color` as Hoorse's `hoorse-push-res.aar` (`#20744A`, kept by Hoorse and the beta), the
crate's manifest meta-data names those, and Trustme's manifest lists its AAR first, which wins. Rebuild the resources and Java glue with `ext/hoorse-push/android/build-res.sh` and `build-glue.sh` after
changing them.

Packaging, from `packages/app`:

- **Mac:** `scripts/package-macos.sh --trustme [--beta-build N]` writes `artifacts/packages/macos-trustme/Trustme.app`,
  signed with the same Developer ID, its icon the Icon Composer documents under `assets/images/trustme/` (the same
  [rules](#hoorse-beta) as the beta's). It carries no bundled
  `hoorse-beta` CLI. Replacing an old `Trustme.app` in place archives the old app and its data folder first, keeps the
  same bundle ID and data folder, and leaves the app quit unless it was open. `--sign-only` finishes an unsigned build
  on the host that holds the identity.
- **Android:** `scripts/package-mobile.sh android --trustme [--beta-build N] [--no-install]` writes
  `artifacts/mobile/package/android-trustme/*.apk`. `google-services.json` must hold an Android client for
  `com.ragokan.trustme.nsh`; `HOORSE_NSH_ALLOW_NO_PUSH=1` builds without push for benches only. Before installing over an
  existing `com.ragokan.trustme.nsh`, the script compares the installed APK's signing certificate with the new APK's
  (`apksigner`); a mismatch or unreadable certificate refuses, uninstalls nothing and leaves the old app untouched (ask the
  manager before replacing a differently signed install). Never uninstall the app.
- **iOS:** `scripts/package-mobile.sh ios-device --trustme [--beta-build N] [--no-sign]` writes
  `artifacts/mobile/package/ios-device-trustme/`; `--install` is refused and the script never installs on the iPad. The
  simulator build is `ios-simulator --trustme`. Build iOS in CI like Hoorse and do not unlock the iPad for an install.
- `--trustme --beta-build N` puts Trustme on the beta train (the beta train's version, `0.1.14`, beta `N`, build `1011400NN`). `--beta`
  and `--trustme` are mutually exclusive, and `all --trustme` builds the simulator app and the Android APK.

The web shell is the Trustme build of the app served same-origin by the Trustme daemon behind Access. Build the static
site from the repo root with:

```sh
node trustme/web/build.mjs --out ~/.trustme/web
```

The builder runs `nsh package App.tsx --target web` with the Trustme manifest and needs `nsh` (the pinned version) and
the app's dependencies; on a build host run it through `rb.sh`. It writes the site to `~/.trustme/web` (or `--out`):
`index.html`, hashed assets, `manifest.webmanifest`, Trustme icons, `trustme-pwa.js` and `sw.js`. The manifest uses
the Trustme identity, `start_url`/`scope` `/`, Ink background `#1b1c1e` and theme colour `#1a73e8`. The daemon's
static route must serve every file there, fall back to `index.html` for app routes, send `Cache-Control: no-cache` on
`index.html` and `sw.js` and immutable caching for hashed assets, and allow the shell's CSP:
`script-src 'self' 'wasm-unsafe-eval'; img-src 'self' blob: data:` (plus `connect-src 'self'` and `worker-src 'self'`
when a CSP is sent).

The shell reads `/trustme/bootstrap.json` instead of pairing: it saves the same-origin host (`ws://`/`wss://<page
host>/ws`, the daemon key and server id, label "Trustme") and dials the encrypted route `/ws/e2ee` with the pure-JS
noble primitives. It never falls back to plaintext `/ws` on the tunnel host and needs no daemon password behind Access.
The early deploy ships Hoorse's own UI (projects are agents); the Dashboard/agents home, the builder Agent UI and the
`/genui/frame` widget page come from their own tracks.

PWA pieces are in place: the manifest, icons and an external `/trustme-pwa.js` register `/sw.js` (registration from the
NSH app module fails in the web runtime); `sw.js` displays `{ title, body, data: { serverId, sessionID } }` push payloads
with the 512/192 icons and opens `/h/<serverId>/s/<sessionID>` on a tap, without caching the shell. Browser Web Push
subscription is not wired yet: the contract still lacks a bootstrap VAPID public key and a Web Push subscription
register/unregister RPC (the existing push token RPCs carry Expo tokens). The old VAPID keys must be preserved when the
contract lands and never committed.

Trustme's server moves with `trustme/install/update.sh` ([README](trustme/install/README.md#updatesh)), and its APK is
signed with `trustme/install/sign-android.sh`. Install over an existing Trustme only, never uninstall it.

## Deployment execution

Deploy the other machine before the deploying agent's own host. When a release stops OpenCode, start
an OpenCode agent on another machine to launch the target's reviewed one-shot job over SSH. The
maintainer pauses the target's sessions and the job waits for OpenCode to go idle. With explicit
approval to stop busy sessions, a reviewed local one-shot job may instead snapshot the running
sessions, restart OpenCode, and prompt only those that did not resume. A Hoorse-only refresh can run
locally: leave the plugin checkout and cc-proxy untouched and verify the same OpenCode PID is still
serving. Dry-run every window, refresh and rollback on the target.

The maintainer authorizes building and installing each piece when ready, subject to the release
gates, and restarting the Hoorse daemon. Confirm current authorization before installing, quitting
apps or stopping services. A Hoorse update does not authorize stopping shared OpenCode.

A Hoorse daemon restart disconnects clients but leaves native execution running. Restarting OpenCode
ends its active turns. Resolve outstanding deletion reports before planning a restart: a recursive
delete can stop at daemon exit ([permanent deletion](docs/agent-lifecycle.md#permanent-deletion)).
Apply the authorization's downtime notice and a fresh non-test activity gate before each daemon stop,
including rollback. A failed or unknown activity read blocks the stop. Check the owned native process
again before any separately authorized native stop.

Before any planned OpenCode restart, check that no plain `opencode` TUI (without `--server`) is
running. A plain terminal TUI spawns its own `serve --service` when none answers and can win the
start race against launchd, which ends the window in manual recovery. A TUI started with
`OPENCODE_PASSWORD="$(opencode service get password)" opencode --server http://127.0.0.1:49374` never
spawns one. The service password is persistent in `~/.config/opencode/service.json`, so that command
works across restarts.

Preflight the target with the release-specific kit and its frozen manifest in a folder outside the
repo and outside `~/.cache` (see [Build](#build)). Prepare the complete script before downtime:
absolute artifact and config paths, backups, log path, manager stop/start commands, bounded readiness
checks and rollback to the matched previous set. If rollback artifacts are missing, rebuild and verify
the matched set before starting the window. An abort that restarts the daemons runs the same readiness
checks before it reports that nothing changed; otherwise it ends in MANUAL RECOVERY and names the
process holding OpenCode's port, because a stray server on that port can hide behind a "nothing
changed" report. Keep a second copy of every release kit and rollback build on another disk.

An operation that stops its own runtime must not leave its remaining steps in an agent turn that the
first step kills. Run it from another machine or as a reviewed one-shot LaunchAgent outside the
runtime's process group, with absolute `ProgramArguments`, an explicit environment and persistent
logs; `launchctl bootstrap` it after validation. A background shell child or `nohup` dies with its
owner's process group. Verify the job has started before the agent exits, then observe its log and
readiness from the other host or have the maintainer do so. A finished one-shot job's label stays
loaded: boot it out before relaunching, and never while `launchctl print` shows it running, since that kills
its rollback.

For releases with Machine, verify the four rings and Mac model name on an isolated macOS daemon
before installing. Compare a busy process with macOS top, Memory Used with Activity Monitor, and Disk
with the Data volume on each supported architecture.

### Lessons from earlier windows

- Manage Claude accounts with `cc-proxy account` on the host that runs the pool; check readiness
  with `cc-proxy doctor` or `cc-proxy status` and follow [Claude launch](docs/accounts.md#claude-launch)
  for post-restart Location warm-up. Other hosts reach that pool through `remotePool`. Hoorse reads
  it through `ccproxy.*` and exposes only the authorized [Check action](docs/accounts.md#claude-pool)
  beyond reading. A separate listener needs its own planned cutover. A warm plugin install does not
  prove both private source dependencies are reachable: [rehearse a disposable install](UPDATE.md#plugin-checkout).
- Stage release kits, seals and RC archives in a folder outside the repo and outside `~/.cache`
  (a cache can be wiped whole), and keep a second copy of kits and rollback builds elsewhere
  ([build](UPDATE.md#build)). Commit before pausing.
- Run each deploy window as a one-shot launchd job in the target Mac's GUI session, so it has the GUI
  session, survives an SSH drop and rolls itself back. When a window stops the agent's own host, start
  it from another machine. Dry-run every window, refresh and rollback until it passes on an idle host
  before applying it. Follow [plugin checkout](UPDATE.md#plugin-checkout) for Location activation
  before testing plugin RPCs after a restart. Check OpenCode's `opencode-pty` helper, not retired
  Hoorse terminals.
- Build from the frozen merged head after the gate, or in parallel on a different machine. A same-SHA
  rebuild does not replace or require a new gate; a new SHA needs new artifacts and its own gate.
  Install only after that exact head passes CI and independent review.
- Restage a new RC or same-version rebuild after a machine's window. If the plugin, cc-proxy and
  OpenCode are unchanged, do a Hoorse-only refresh on the same OpenCode PID; don't stop OpenCode a
  second time.
- An OpenCode version bump needs the companion plugin's byte-for-byte version snapshot and test
  binary too. The daemon bridge uses the plugin's native account fixture; leaving the old pin can
  exercise the older binary there even when Hoorse's harness has moved.
- Before a bump, run the plugin e2e and bridge tests on the unchanged tree against the official new
  binary. Upstream behavior changes show up there and not in release notes: 2.6.5's durable doorbell
  silently stopped the plugin's admit-then-wake writes from waking idle sessions.
- `launchctl bootout` returns before the label is gone: poll `launchctl print` until it fails.
- A launchd service that runs a new binary path (an AOT OpenCode build, a compiled daemon) needs a Full Disk Access
  grant on that exact path before its switch. macOS keys privacy grants by the binary's path and signature; without
  the grant, a shell the service starts waits on a prompt nobody sees on a headless Mac. Run the service from one fixed
  regular file, never a symlink, so one grant covers every later build with the same signing identity. A launchd job
  cannot read the system `TCC.db` ("authorization denied"): check the grant over SSH before the window, and after the
  switch run one real shell command through the service.
- Run the release's device performance checks on a build before the RC; a device pass after CI and
  the builds costs another RC for each regression it finds.
- A deploy kit's guard blocks on any second process of the installed OpenCode binary, whatever its
  config, such as a CI gate's short-lived e2e server. Retry once it is gone; never kill a server you
  do not own.
- A desktop-owned daemon stops when Hoorse.app quits. A host that must keep its daemon through app
  quits runs a CLI-started daemon (`hoorse daemon start`, app attached), which survives until the
  machine reboots, or the launchd service ([UPDATE.md](UPDATE.md#deploy-a-daemon)).
- Check config against the target daemon version: older strict builds can reject new keys. Stage
  key additions while stopped and restore the old config on rollback. For a staged JSON value, use
  `plutil -extract`, not `plutil -lint`; this does not replace validating with the target release.

### Upgrade OpenCode

Upgrade each machine in its own approved window, the deploying host last, as
[deployment execution](#deployment-execution) describes, and install the new OpenCode before starting
the matched Hoorse daemon or plugin. Apply plugin and cc-proxy changes in the same stopped interval;
stage the matched Hoorse binary and app for the refresh after OpenCode is ready. Follow the
[version rule](docs/opencode.md#version-rule).

1. Drain turns, background jobs, automations and subagents. Stop every server that loads the plugin
   checkout ([plugin checkout](#plugin-checkout), step 2). Boot out the OpenCode agent and poll until
   its label and PID are gone. Keep a laptop awake with its lid open; a closed lid blocks the window
   unless it is on AC and `pmset -g` reports `SleepDisabled 1`. **Hoorse stays up** in external mode:
   it does not relaunch OpenCode and adopts the new native PID once ready. Check for a port holder or
   a competing OpenCode process before making changes and again before restarting, including a test
   server on another port using the installed binary. If a foreign OpenCode server or a foreign
   Hoorse daemon occupies a required port, block and report its PID, command, parent and likely owner;
   never signal it.
2. Back up the effective database (`OPENCODE_DB` if set) with SQLite's backup while every writer is
   stopped, and check the backup opens. Native migrations have no down step. Copy the launchd agent's
   absolute binary into the same backup and record its sha256 and `--version`: `upgrade` replaces it
   in place, and without the copy a rollback needs the network during downtime. OpenCode's own updater
   can replace that binary under a running service, so read the running version, not the file. A
   window that finds the target already on disk skips the install, backs up the on-disk binary and the
   database with every writer stopped, and its restart loads it.
3. Stage the target OpenCode binary and verify its SHA-256 before downtime; a missing or wrong-hash
   staged binary blocks preflight. Use the approved digest from the same version on another machine
   or the npm `@opencode/cli-darwin-arm64` package. Install the staged binary by same-directory
   rename to avoid a network dependency in the window. If the plan uses `upgrade <version>`, run the
   agent's absolute binary in the GUI session (`gui/<uid>`). Verify `--version` and the installed
   digest either way. Hoorse does not install or upgrade OpenCode.
4. Remove obsolete config keys, bump the [plugin checkout](#plugin-checkout) and install matched
   cc-proxy. Verify the client patch still handles reasoning deltas even if the chunk was renamed.
   Review added and changed routes against the allowlist; env-secret and MCP app routes stay refused.
5. Bootstrap OpenCode and pass [native readiness](#opencode-provisioning) before refreshing Hoorse.
   Do not run an untested intermediate mix of versions.

The OpenCode desktop app adopts a same-version service; a different version replaces it with its
bundled CLI, with no env. Update the desktop app and the CLI together, and keep "Keep running in the
background" on.

Roll back with the same gates, in reverse order: Hoorse first, then the native stack. Stop writers
and back up the current database before restoring the old matched native binary, plugin and config.
OpenCode's SQLite migrations are forward-only. On isolated databases, 2.5.0 reopened a 2.5.1 one
(ignoring the added `env_secret` table), and 2.5.1 reopened one 2.6.0 had migrated (its three migrations:
`session_media_blobs`, `automation_timeout`, `session_asset`): each read the same sessions and
automations, wrote a new session and left the `migration` journal unchanged, and the newer release
reopened the result. Media that 2.6.0 stored in its new blob tables can be missing under 2.5.1. Such a
rollback keeps the database and pairs the older release with its compatible plugin. Rehearse other downgrades on a private copy;
check writes and required artifacts as well as reads. Restore the pre-upgrade database only for a
deliberate data rollback or integrity failure; this discards intervening writes.

## Installed identities

Install permanently as **Hoorse**.

| Identity           | Production                                                            |
| ------------------ | --------------------------------------------------------------------- |
| CLI                | `~/.local/bin/hoorse`                                                 |
| Daemon home        | `~/.hoorse` (`HOORSE_HOME` remains the override)                      |
| Daemon port        | `3737` (default)                                                      |
| Daemon manager     | launchd `com.ragokan.hoorse.daemon`, or the Hoorse app                |
| OpenCode service   | a launchd agent you name (see [provisioning](#opencode-provisioning)) |
| Claude accounts    | cc-proxy; preserve adopted legacy homes                               |
| Account CLI        | `~/.local/bin/cc-proxy`                                               |
| Mac app            | `/Applications/Hoorse.app`                                            |
| Mac app ID         | `com.ragokan.hoorse`                                                  |
| Mac data directory | `~/Library/Application Support/Hoorse`                                |
| CLI signing ID     | `com.ragokan.hoorse.daemon`                                           |
| App URL scheme     | `hoorse`                                                              |

The Mac app's production defaults are in `packages/app/src/features/system/local-daemon/desktop-profile.ts`.
The production mobile app is Hoorse, ID `com.ragokan.hoorse` (also the Firebase package). Production
and Beta are release IDs, not Debug variants. Use simulators and emulators for test installs, and
packaged releases for device acceptance. Native provider credentials stay in OpenCode.

Back up release config, binaries and manager definitions before changing them. Keep the approved
admission hashes and deliberate custom ports. Review a generated service definition before installing
it, including its HOME/XDG/PATH/database environment. Where the Mac app owns the daemon, do not start
a second manager for the same home; a login LaunchAgent that opens Hoorse.app at login carries no
password, since the daemon reads `daemon.auth.password` from its home's `config.json`.

If a password must change, pipe it in from a variable or a private file:
`printf '%s\n' "$PASSWORD" | hoorse daemon set-password --home ~/.hoorse`. Never write it into a
command, a script or a log. Never copy a live SQLite database.

## Release version

Keep the chosen version fixed during QA and date its changelog for the release day. Update the root
and workspace `package.json` versions (protocol, client, server, cli) with their `bun.lock` workspace
entries, and the app's `version` and `build` in `packages/app/nsh.json`. The plugin keeps its own
version; select its reviewed exact commit in the root dependency and lockfile. The app uses those same
workspace packages. The standalone compiler reads the root manifest. Do not edit generated projects to
bump a version.

## Build

Run the [release checks](docs/testing.md) and [platform QA](docs/qa.md) against the same candidate.
Run `bun install --frozen-lockfile` at the release commit before building; it applies registered
patches. Apply the [clean-dist rule](MEMORY.md#gotchas-any-task-can-hit) first. Keep caches between
builds; native patches and new native dependencies need rebuilt binaries. Build every release in the same source
checkout with the same mirrors (`HOORSE_NSH_MIRRORS`): cargo compiles the whole app again at a new path, 17 minutes
for the Mac, Android and iOS apps against about one with the crates in place.

The maintainer's Macs do all of it with one command, `~/.config/hoorse/release/release.sh <version> <beta number>`: the
full gate beside both builds, then every device at once. It leaves OpenCode, the plugin checkout, cc-proxy and Trustme alone, so
a release that changes one of those needs its steps below as well.

For iOS release QA, run the Release artifact with its JS bundle embedded. Save an accessibility
snapshot beside sheet screenshots and verify the controls are exposed. For reconnect changes, check
physical-device push/reconnect and real desktop sleep/wake on the candidate. An ADB reverse link or a
fixture does not prove VPN path recovery.

Record export and build times separately from the timed release smokes. Leave time for the untimed
build steps at [utility priority](docs/testing.md#shared-machine). The NSH packaging applies utility
priority through its mirrors; wrapping the whole release command also clamps its smoke. If a smoke
times out, retry the relevant check below on an idle machine from a normal-priority shell with
`HOORSE_NORMAL_PRIORITY=1`. That flag skips the wrapper's clamp; it cannot lift a clamp inherited from
a parent process. Keep the smoke deadlines unchanged.

| Artifact                     | Command / check                                                                                                                                                                                                                             |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Signed `hoorse-darwin-arm64` | `bun run build:binaries -- darwin-arm64` (AOT with bounds-check hardening on the pinned Bun, the only release target; `claude-launcher-darwin-arm64` is written beside it); run `bun scripts/smoke-binary.ts artifacts/hoorse-darwin-arm64` |
| Mac app (`Hoorse.app`)       | `HOORSE_MAC_SIGN_IDENTITY=<SHA-1> sh packages/app/scripts/package-macos.sh <out>`; the script verifies the signature                                                                                                                        |
| ARM64 APK                    | `sh packages/app/scripts/package-mobile.sh android --no-install` with `GOOGLE_SERVICES_FILE` and the signing env set; inspect package ID (`com.ragokan.hoorse`), signer SHA-256 and the local-network permission                            |
| Signed iOS app               | `sh packages/app/scripts/package-mobile.sh ios-device` (signed `.ipa`, not installed); see [iPad](#iphone-and-ipad)                                                                                                                         |
| oc-plugin source             | Each host loads `packages/oc-plugin` from its own live Hoorse checkout ([plugin checkout](#plugin-checkout))                                                                                                                                |
| `cc-proxy` CLI               | Build it from its pinned source ([cc-proxy build](#build-cc-proxy))                                                                                                                                                                         |

The Mac packaging verifies the signature and designated requirement (`codesign --verify --deep
--strict` in `package-macos.sh`); it does not launch the app. Build each artifact with its own log.
`HOORSE_SHARED_BUILT=1` is set only after a completed shared build; see
[build sync](docs/development.md#workspace-package-builds).

Before shipping a release that raises the [tested OpenCode version](docs/opencode.md#version-rule),
confirm each host runs at least that version; older hosts lose writes.

The plugin loads source: hoorse-oc-plugin (oc-plugin) is the workspace package `packages/oc-plugin`
([config and plugin](docs/opencode.md#config-and-plugin)), and each host runs it from its own
[live checkout](#plugin-checkout). `bun install --frozen-lockfile` needs read access to its private
git dependency, cc-proxy, through your GitHub HTTPS credential helper. Do not put a token in a
dependency URL or lockfile.

Neither the binary nor the Mac app bundles OpenCode or the plugin. Each host needs its own OpenCode,
cc-proxy and a live checkout. The service resolves the installed binary on each launch; never
substitute a CI-cache binary for production.

In an SSH build shell put the CI Bun (`scripts/bun-version.txt`) on PATH and set
`ANDROID_HOME="$HOME/Library/Android/sdk"`. Set `JAVA_HOME` if the packaging script's JDK 21 default is
unavailable. Android packaging requires a Firebase config covering `com.ragokan.hoorse`: it is read from
`~/.config/hoorse/secrets/google-services.json` (outside the repo, so every build host needs its own copy) or
from `GOOGLE_SERVICES_FILE`, an absolute path. See
[packages/app/AGENTS.md](packages/app/AGENTS.md). Keep credentials out of artifacts and evidence.
Nothing is uploaded or published.

Keep release artifacts, kits and RC archives in a folder outside the repo and outside `~/.cache`: a
cache can be wiped whole. Keep the kit's `CURRENT.md`, `SHA256SUMS` and frozen manifest with the
artifacts and build logs.

### Build cc-proxy

Build from a separate clone before downtime, at the cc-proxy pin in the release commit's root
lockfile. Use the [Mac GUI Git context](#plugin-checkout) for private repository access. Never build
in the live checkout.

```bash
git clone --no-checkout https://<github-user>@github.com/ragokan/cc-proxy.git <cc-proxy-build>
git -C <cc-proxy-build> checkout --detach <cc-proxy-pin>
(cd <cc-proxy-build> && bun install --frozen-lockfile && bun run build)
```

Record the source SHA and binary hash. Back up the previous binary and install during the
stopped-server window:

```bash
install -m 0755 <cc-proxy-build>/dist/cc-proxy ~/.local/bin/cc-proxy
```

### Sign the Mac builds

Keep the approved signing identity and these identifiers stable between releases:
`com.ragokan.hoorse.daemon` for the CLI and `com.ragokan.hoorse` for the desktop.

`hoorse-darwin-arm64` and `Hoorse.app` are signed with a certificate from the login keychain, so macOS
keeps their privacy grants (Downloads and Documents access, Local Network, notifications) and Keychain
"Always Allow" answers across updates. An ad-hoc signature's designated requirement is its cdhash,
which changes with every build, so macOS would treat each update as a new program.

Sign Mac releases with a **Developer ID Application** certificate and set
`HOORSE_MAC_SIGN_IDENTITY` to its SHA-1 for every Mac build. The resolver can fall back to an Apple
Development identity, but do not use that fallback for a release. The builds pick the identity
themselves (`scripts/mac-sign-identity.mjs`): `HOORSE_MAC_SIGN_IDENTITY` when it is set, as a SHA-1 from
`security find-identity -v -p codesigning` or a name; otherwise a Developer ID Application identity,
else an Apple Development one. Of a renewed certificate beside the old one, both under one name, they
take the one that expires last; `codesign -s <name>` refuses that name as ambiguous. With no identity,
or two different names of one type, the build stops; there is no ad-hoc fallback.
`bun --no-env-file scripts/mac-sign-identity.mjs` prints the choice. `scripts/build-binaries.ts`
resolves it the same way for the binary; the Mac app's `package-macos.sh` takes
`HOORSE_MAC_SIGN_IDENTITY` (the SHA-1).

A Developer ID requirement pins the identifier and the team (`certificate leaf[subject.OU] = <team>`),
not the certificate: a renewed or replaced Developer ID certificate of the same team keeps every
grant. They reset when the identifier or the team changes. `codesign -d -r- <binary or app>` prints
the requirement.

Both use hardened runtime and a secure timestamp (so the builds need the network). The binary's only
entitlement is `com.apple.security.cs.allow-jit`: without it Bun and V8 can't map JIT memory and run
several times slower. The Mac app takes the entitlements its `nsh.json` declares. If macOS shows
"codesign wants to sign using key … in your keychain", the build waits until someone at that Mac
clicks Always Allow.

Nothing is notarized: the apps are installed by direct copy (`rsync`, `ditto`, `install`), which sets
no quarantine flag, so Gatekeeper never assesses them. A downloaded copy would be quarantined and
refused ("Unnotarized Developer ID"). Verify the app with `codesign --verify --deep --strict` and its
designated requirement.

## OpenCode provisioning

[opencode.md](docs/opencode.md#service-hosting) owns service modes, ownership and quit semantics. A
host runs native OpenCode's shared service from a plain launchd agent, and Hoorse observes it in
external mode; where the Mac app owns the daemon, it is the desktop-owned daemon that Hoorse starts.

Configure each host's global OpenCode JSONC with the plugin checkout, native todos and the
ten-minute Location idle timeout. Generate the snippet with `bun scripts/opencode/config.ts` on the
destination host and merge it into the existing config. It sets `package` to the absolute path of
`~/coding/hoorse-live/packages/oc-plugin` and refuses unless that checkout is [ready](#plugin-checkout). It resolves
`ccProxyRoot` to `~/.cc-proxy`, `ccProxyPath` to `~/.local/bin/cc-proxy`, `ccProxyHelperHome` to
`~/.cc-proxy/helper`, and sets `ccProxyUrl` to `http://127.0.0.1:7474`. The snippet also supplies the
todo/idle timeout, MCP startup/catalog timeouts and the
[web search defaults](docs/opencode.md#config-and-plugin) from `scripts/opencode/opencode.jsonc.in`.

- Merge `mcp.timeout` into the existing `mcp` object, keeping `mcp.servers`; never replace `mcp`.
- Merge the template's experimental fields into the existing `experimental` object. Keep any
  top-level Automations opt-out and unrelated host keys.
- Append the search allow rule after broader global permission rules instead of replacing the host's
  permission array.
- Keep native config-command delegation disabled as the runtime doc specifies.
- If you keep the config in dotfiles, re-add the merged config there so a later apply keeps it.

Install the [OpenCode agent](#opencode-as-a-plain-launchd-service) only under the deployment
authorization. Use the native HOME/XDG/database and the
[reviewed launch environment](docs/opencode.md#persistent-shared-service), including an installed
UTF-8 locale, tool PATH, Claude paths and the GUI-session Keychain context. `service.json` stays
private and loopback-only; keep its password, port and unrelated keys. A daemon binary update does not
restart this service. Stop it with `launchctl bootout gui/<uid>/<label>` (`KeepAlive` relaunches it
after `opencode service stop`), start it with
`launchctl bootstrap gui/<uid> ~/Library/LaunchAgents/<label>.plist`, and restart it with
`opencode service restart`. For an explicit launchd deployment restart, use
`launchctl kickstart -k gui/<uid>/<label>`. On a host that runs our AOT OpenCode build (see the machine
notes), restart only with `launchctl kickstart -k`: `opencode service restart` starts the CLI found on `PATH`
outside launchd and replaces the plist's binary.

Readiness on each machine:

- The registered loopback URL answers authenticated `/api/info` with the native PID, and returns 401
  without authentication. Repeat after a native replacement.
- `opencode service status` reports the PID shown by `launchctl print gui/<uid>/<label>`.
- oc-plugin (plugin ID `opencode-improved`) is active from the [live checkout](#plugin-checkout). CLI/TUI discovery reuses
  that PID; Desktop reaches This computer.
- A TUI-originated turn shows live in Hoorse. A Hoorse restart or quit leaves the native PID and turn
  running.
- After a launch-environment change, a fresh terminal reports `UTF-8` from `locale charmap` and takes
  non-ASCII input without shell locale overrides.

### OpenCode as a plain launchd service

Each machine runs the service from an agent at `~/Library/LaunchAgents/<label>.plist`, in
`gui/<uid>`. Choose the label (for example `com.example.opencode-service`); Hoorse does not depend on
it. Take each machine's values from its own running server; never copy one host's values to another:

```xml
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>Label</key><string>com.example.opencode-service</string>
<key>ProgramArguments</key><array>
  <string>/Users/you/.opencode/bin/opencode</string><string>serve</string><string>--service</string>
</array>
<key>EnvironmentVariables</key><dict>
  <key>HOME</key><string>/Users/you</string>
  <key>PATH</key><string>…the running server's PATH…</string>
  <key>XDG_CONFIG_HOME</key><string>/Users/you/.config</string>
  <key>XDG_DATA_HOME</key><string>/Users/you/.local/share</string>
  <key>XDG_STATE_HOME</key><string>/Users/you/.local/state</string>
  <key>XDG_CACHE_HOME</key><string>/Users/you/.cache</string>
  <key>OPENCODE_DB</key><string>/Users/you/.local/share/opencode/opencode.db</string>
  <key>LANG</key><string>en_US.UTF-8</string>
  <key>OPENCODE_LOG_LEVEL</key><string>WARN</string>
  <key>BUN_CONFIG_MAX_HTTP_REQUESTS</key><string>1024</string>
  <key>NODE_ENV</key><string>production</string>
  <!-- plus reviewed non-secret overrides such as OPENCODE_CLAUDE_PATH and OPENCODE_IMPROVED_CC_PROXY_PATH -->
</dict>
<key>WorkingDirectory</key><string>/Users/you</string>
<key>Umask</key><integer>63</integer>
<key>RunAtLoad</key><true/>
<key>KeepAlive</key><true/>
<key>ThrottleInterval</key><integer>10</integer>
<key>StandardOutPath</key><string>/dev/null</string>
<key>StandardErrorPath</key><string>/Users/you/Library/Logs/opencode-service.err.log</string>
</dict></plist>
```

No password goes in the plist: `--service` reads it from `$XDG_CONFIG_HOME/opencode/service.json`.
Keep Hoorse in external mode with `passwordSource: "native"`; it reads the native registration. For
version changes follow [Upgrade OpenCode](#upgrade-opencode). Lint changed plists with
`plutil -lint`; boot out the old job and wait for its label, PID and configured listener to clear
before bootstrapping the replacement. `kickstart -k` restarts an unchanged definition only after the
same downtime, ownership and activity checks. Read `~/Library/Logs/opencode-service.err.log` for
startup errors.

Compare the new server with the old server's actual environment, not just the old plist. List names
only with `ps eww -p <pid> | tr ' ' '\n' | grep -E '^[A-Z_][A-Z0-9_]*=' | cut -d= -f1`. Privately
compare only the approved HOME, PATH, XDG roots, database, locale and tool-path values; never dump the
whole environment. Allow ordinary launchd additions (`XPC_*`, `OSLogRateLimit`, `SHELL`,
`SSH_AUTH_SOCK`, `TMPDIR`). For other inherited values, verify they match `launchctl getenv`.

### Plugin checkout

Each host's OpenCode loads oc-plugin from `~/coding/hoorse-live/packages/oc-plugin`, in that host's
own clone of ragokan/hoorse (the live checkout), by absolute path. The config names a directory, not
a SHA, so moving the checkout edits neither config nor dotfiles. The generator
(`bun scripts/opencode/config.ts [<commit>]`) prints the entry and exits non-zero unless the live
checkout is a clone of ragokan/hoorse with a clean tree, cc-proxy installed at the root lockfile's
pin and oc-plugin's generated validators (`packages/oc-plugin/aot/`), and, when a commit is given,
HEAD at that commit. Commits from before oc-plugin moved into this repository have no
`packages/oc-plugin`: never move the live checkout back past it. [Config and plugin](docs/opencode.md#config-and-plugin) owns what OpenCode
does with that directory, including that a running server keeps the plugin it loaded until it restarts.

**Bump, per host.** Every OpenCode server that starts loads the checkout as it is then, and a running one
still starts the Claude launcher from it; a server on 0.1.10's plugin or older also reloads it when its files
change. Moving the checkout or installing under a running server mixes new or half-written source with the
old. Keep every such server stopped from the first change until the checkout is installed and validated.
Begin with no subagent, automation or turn running.

1. **Preflight, servers still running.** `git -C ~/coding/hoorse-live fetch` changes only `.git`.
   ragokan/hoorse is public, so the fetch needs no credential and runs from any shell. Installs need
   the GitHub credential for the private git dependency, cc-proxy (the rehearsal below, step 3, a
   rollback and the [cc-proxy build](#build-cc-proxy)). `gh` keeps its token in the login Keychain,
   which an SSH shell cannot use. Run those from a terminal in the logged-in GUI session on that Mac
   (the GUI Git context), or as a one-shot LaunchAgent bootstrapped into `gui/<uid>` whose absolute
   `ProgramArguments` are `/usr/bin/env`, `-i`, `HOME=<home>`, `PATH=<server PATH>`,
   `GIT_TERMINAL_PROMPT=0`, `GIT_ASKPASS=echo` and the command, with output files in a temp
   directory, and `BUN_INSTALL_CACHE_DIR` on the internal disk (`~/.bun/install/cache`): the repo's `bunfig.toml`
   cache can sit on an external volume (a host's devcache), which a launchd job cannot read without a TCC grant,
   and `bun install` then blocks without output. Read them, then `launchctl bootout` the job and delete the plist
   and directory. The Mac must be awake with its keychain unlocked. A prompt needs the maintainer's Keychain "Always Allow"
   for the helper; stop and report it, never change ACLs. Never use SSH-protocol Git to GitHub, and
   never print a token. Then, without touching the working tree, check that `git status --porcelain`
   prints nothing (stop on a dirty tree) and `git cat-file -e <commit>^{commit}` succeeds for the
   release commit. The move is `git checkout --detach <commit>`; never reset, stash or discard here.
   Record the current checkout HEAD, the previous matched Hoorse release and private backups of the
   live config, its dotfiles source and the cc-proxy binary. A checkout-only rollback uses that
   previous release's commit.

   On **each machine**, rehearse the exact commit in a disposable checkout with a fresh Bun cache
   and the same GUI Git credential helper. Run the CI Bun's `bun install --frozen-lockfile`,
   check `node_modules/cc-proxy/.bun-tag` against the root lockfile, and check the cc-proxy
   artifact's SHA-256 against the build record. A warm cache or a Hoorse-only fetch does not prove
   access to cc-proxy. Stop before downtime if any rehearsal fails; never put credentials in URLs or
   logs.

2. **Stop every server that loads the checkout.** Once the work is settled, boot out the OpenCode
   agent under the current authorization ([provisioning](#opencode-provisioning)) and poll until
   `launchctl print` no longer finds it. Stop every dev daemon on the Mac whose config is not
   external first: without a mode, it starts OpenCode itself onto the half-updated checkout. The
   TUI's and OpenCode Desktop's service on port 49374 and any other `opencode` server read the same
   global `opencode.jsonc` and load the checkout too: look for them with
   `lsof -nP -iTCP:49374 -sTCP:LISTEN` and `pgrep -fl opencode`. If one you don't own is running, stop
   and ask before touching the checkout; never signal it.
3. **Change the checkout with everything stopped.** Do not bootstrap the agent or open an OpenCode TUI
   or Desktop meanwhile: each would launch a server onto a half-updated checkout.
   1. Make the recorded move.
   2. `git status --porcelain` prints nothing.
   3. Run the CI Bun's `bun install --frozen-lockfile` in the checkout using the rehearsed GUI
      Git context.
   4. Install the matching [cc-proxy build](#build-cc-proxy).
   5. `bun scripts/opencode/config.ts <commit>`, run in the live checkout, passes. On a move
      that changes no option its snippet equals the config's entry. Merge it on first provisioning or if the
      release changes an option such as `ccProxyPath`.

   If any of these fails, stay stopped and roll back (step 5) before any restart.

4. **Restart and accept.** `launchctl bootstrap gui/<uid> ~/Library/LaunchAgents/<label>.plist` starts
   the service. A laptop must be awake with its lid open. Then:
   - Poll `GET /api/plugin` with a normal folder's `location[directory]` on the server URL,
     authenticated as for `/api/info`, until `opencode-improved` (oc-plugin's plugin ID) is `active`.
     Require `source` of type `local` and the path of `packages/oc-plugin` in the checkout. A local
     source reports no version; check that `rev-parse HEAD` in the checkout equals the release commit. A `failed` entry for the checkout's path has no ID. A plugin
     that is not `active` never removed the server password from the environment: stop the server
     again and fix it or roll back before it runs agents.
   - During [Location activation](packages/server/src/opencode/activation.ts), retry a read-only
     acceptance probe such as `ccproxy.quota.get` on `rpc.unavailable` for up to 30 s. Do not replay a
     caller's RPC: the same error can mean its Location closed mid-call.
   - No child of the server holds `OPENCODE_PASSWORD` or `OPENCODE_SERVER_PASSWORD`. Print names only,
     never values. Per child:
     `ps eww -p <child pid> | tr ' ' '\n' | grep -E '^OPENCODE_(SERVER_)?PASSWORD=' | cut -d= -f1`.
     No output means clean.
   - Check `cc-proxy status` and `cc-proxy doctor` separately from native HTTP health, comparing
     `doctor` with its result recorded before the stop: only a new failure blocks. Then the
     [readiness checks](#opencode-provisioning) and the release's acceptance. On Hoorse hosts,
     exercise Claude and AI Gateway turns when the native stack changes. For a continued-Claude check,
     verify worker ownership and its launch token without printing the token; an exited starter PID
     is not a second live worker. If relevant after a cache wipe, verify the service's live
     `opencode-pty` child, its extracted binary and socket. Archive acceptance sessions through
     OpenCode on every exit path; leave a seed open only until its continuation check.
5. **Roll back the matched previous release with every server still stopped.** Restore the previous
   Hoorse release, live OpenCode config, managed dotfiles source, the cc-proxy binary and live checkout
   together: `git -C ~/coding/hoorse-live checkout --detach <previous release commit>` and
   `bun install --frozen-lockfile` using the same GUI Git context, then run the previous Hoorse
   release's generator and acceptance checks. Restart only after restoring and validating the matched
   set, then recheck host connectivity and Claude readiness. A rollback after acceptance begins with
   step 2 again.

Agents change oc-plugin in a worktree or another clone, never in the live checkout
([the rule](docs/opencode.md#config-and-plugin)).

## Deploy a daemon

Updating the Hoorse binary does not require restarting OpenCode. Moving the live plugin follows
[plugin checkout](#plugin-checkout). If the deploying agent runs on the host, use the
[detached/other-host execution plan](#deployment-execution).

1. Install the matching binary as `~/.local/bin/hoorse` with executable permissions.
2. Where launchd manages the daemon, `hoorse daemon restart --home ~/.hoorse`: the daemon exits 75 and
   launchd starts the new binary in its place. `launchctl kickstart -k gui/<uid>/com.ragokan.hoorse.daemon`
   does the same without a running daemon to ask. An environment change needs a launchd
   bootout/bootstrap of the refreshed plist instead (`hoorse daemon service` prints one).
3. Where the Mac app owns the daemon, coordinate quitting the desktop, install the binary and app, then
   reopen it.
4. Check `hoorse daemon status --home ~/.hoorse --json` and `opencode service status`. Check the
   native version and identity, and verify the plugin is `active` from the checkout at the expected
   SHA.
5. `/api/health` answers on configured Hoorse listeners and, with admission enabled, unauthenticated
   `/api/status` returns 401. For `auto:3737`, check the loopback/LAN/Tailscale targets and refusal on
   other interfaces. Read fresh daemon and native logs and Settings → Logs.
6. On each host, create a session and complete a turn. Check reconnect and mobile
   background/resume: earlier transcript messages return and stay beside a fresh reply. Reopening
   from History is a recovery action and does not pass the resume check. With a hardware keyboard,
   open Command Center, type immediately and select a file. For mobile transport changes, verify the
   installed app takes the native encrypted route on-device. [QA](docs/qa.md) owns what to record.
7. For the Board, check `gh auth status` on each host that serves it (its Project view also needs
   `gh auth refresh -s read:project`), then open the sidebar's Board row: the project's columns answer. The app, daemon and plugin go out as one matched set ([Board](docs/board.md)).

For a failed installation, stop only the Hoorse manager and restore its matched app, binary and
config set. If rollback also changes shared OpenCode or its database, settle native work and verify
ownership and database closure first.

## Update the Mac app

Quit the app and replace `/Applications/Hoorse.app` with the kit's signed app (`ditto`); keep the
previous bundle until verification. Quitting the app leaves the external native service running; where
the app manages its local daemon, reopen the app after replacing it.

Check `codesign --verify --deep --strict`, the bundle ID (`com.ragokan.hoorse`) and the version, then
launch on the Mac; an SSH install is not an on-screen smoke. Check sidebar startup and
narrow-to-wide resizing, and that the first sidebar row sits below the window controls. An
active-work quit dialog needs the user; do not force-kill it. A login LaunchAgent that runs
`/Applications/Hoorse.app/Contents/MacOS/Hoorse` needs a plist change if that executable name changes.

## iPhone and iPad

iOS builds are signed with an Apple Development identity and the team's wildcard development profile
(`iOS Team Provisioning Profile: *`). The app has no capability that needs an explicit App ID, so
nothing is registered. Adding a capability (push, app groups) makes Xcode register the App ID, which
fails while another team holds it; decide that first. Never delete the wildcard profile. It lasts a
year, and Xcode renews it. `xcrun devicectl device profile list --device <udid>` shows the expiry.

A team change can't install over the app: iOS refuses an upgrade whose application identifier
(`<team>.<bundle id>`) differs ("does not match installed application's application-identifier string
… rejecting upgrade"). With the owner's approval, close the app, copy its data container
(`Documents`, `Library/Application Support`, `Library/Preferences`) out with `devicectl device copy
from`, uninstall, install the new build and restore the data before first launch. For selective
recovery, the NSH `storage.json` (with the `storage.log` beside it, if there is one: NSH appends changes
there and rewrites the file when the log outgrows it and when the app quits) goes under
`Library/Application Support/nsh/com.ragokan.hoorse/`. That restores container data, not Keychain
items: plan to re-enter saved host passwords and route headers if the new team cannot read them.

A new device needs, once: a USB cable, Trust on the device, `xcrun devicectl manage pair --device <id>`
and Developer Mode. If using a Personal Team build, also trust the developer under Settings → General →
VPN & Device Management after the first install; a paid team's build does not need that step.

Build on a Mac that holds the signing identity with the NSH app's iOS signing in
`packages/app/scripts/package-mobile.sh`; the iPad's UDID comes from `HOORSE_IPAD_UDID` and the paid team from `HOORSE_APPLE_TEAM`
(`~/.config/hoorse/devices.env`):

```sh
sh packages/app/scripts/package-mobile.sh ios-device   # signed .ipa under packages/app/artifacts/, not installed
```

The script picks the team's wildcard profile and the Apple Development identity its certificate names,
and verifies `application-identifier` is `<team>.com.ragokan.hoorse`. Never register an App ID for it
(the `ios-profile` subcommand would; do not run it).

An install can fail on a locked iPad with CoreDeviceError 10003 ("the device was still locked"); wait
for the owner to unlock it before retrying. A launch always needs it unlocked.

## Android

Release APKs are signed with a dedicated Hoorse release key (RSA 4096) kept outside the repo. Keep its
README with the key: it owns the SHA-256 fingerprint and the env the packaging reads. Build as in the
[build table](#build); supply the release keystore and alias via `NSH_PACKAGE_ARGS`. `adb install -r`
preserves app data for a compatible update with the same package ID and signer. A different signer
(including a debug key) cannot update in place. Stop and ask before uninstalling: removal erases app
data, and the user may need to re-add hosts and passwords.

A personal phone is installs only: no measurements, taps, screenshots or Home presses. Install under
the phone's lock, and wait while Hoorse is the top activity. Keep the source revision and the APK's
hash with the evidence.
