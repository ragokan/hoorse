# src/core/native — the app's nshms in core

What core builds on the app's own native modules (`native/`): the loader `App.tsx` calls at launch, the
encrypted routes' only crypto, the secure store for the saved hosts' secrets, and the Mac app's access to
its local daemon (used by src/features/system).

## At launch

`App.tsx` calls `loadNativeModules()` (`native-modules.ts`) before `createCore()`. Each nshm loads through an
`import()` behind a `platform.os` check. A static import would fail the web build, which links no nshm. On the
web encrypted routes fail with `E2eeUnavailableError` and the secrets stay in Storage.

**The guard.** `secureStoreFor` keeps the module only where `builtFor()` is the platform the app runs
as. `nsh test`'s headless runner links the Mac's build and plays iOS by default, so the module isn't kept
there. A headless run that plays macOS passes the guard, so the module gives it a fake instead
(`native/hoorse-secure-store/src/fake.rs`): the headless driver installs it before the app starts, and
values stay in memory. A test reads them with `app.fake("hoorse-secure-store", "items")`. No headless run
reaches the login keychain. Neither this fake nor the fake Mac below is in a package: `native/fakes-build.rs` compiles them in
every build but `nsh package`'s (its `runner` profile), and `scripts/check-package-fakes.mjs` fails a packaged binary that has one.

**One workspace per app.** NSH writes one generated Rust workspace (`.nsh/rust`) per app; the crate set
varies by target (`nsh.json` `"targets"`). Two `nsh` commands for different targets in the same checkout at once
rewrite it under each other ("no matching package named `nsh-app-…-hack`", "the description of 4 Rust
crates has 2 UI sets"). Run them one at a time, or in separate worktrees.

## `hoorse-crypto`

`e2ee-primitives.ts` hands `HoorseCrypto` to core with `useNativeE2eeCrypto(HoorseCrypto)`. It is the
`E2eePrimitives` contract exactly, synchronous, with bytes as `Uint8Array` both ways: NSH's `Vec<u8>` crosses
as a copied `Uint8Array`, so no base64 is needed.

- The first request for encrypted-route primitives, including a Settings availability query, triggers the
  known-answer check (`failedE2eeKnownAnswer`). The result is cached per module, with one `[e2ee]` line
  reporting the outcome. There is no fallback. Without the module, or with one that fails,
  encrypted routes can't run, and `E2eeUnavailableError` says which (`module_missing`,
  `known_answer_failed`). Core's planner leaves those routes out (the host's plain routes still dial) and a
  host with only encrypted ones shows the reason as its connection error; Settings › Hosts › Addresses
  shows `e2eeUnavailableIssue()` beside each encrypted address.
- The primitives live in `native/hoorse-crypto/core`, a dependency. NSH's generated workspace builds an
  app's nshm crates at `opt-level = 0` in development builds, and RustCrypto's generic AEAD would compile
  there, unoptimized: 17 MiB/s against 380.
- `inflateText(blocks, dictionary, length, checksum)` reads one compressed text frame (hosts/text-frames.ts hands the
  module over with `useNativeTextFrames`): the frame's DEFLATE blocks over the socket's 32 KiB window (zlib-rs through
  flate2, the backend that takes a preset dictionary), as exactly `length` bytes whose Adler-32 is `checksum`. The JS
  inflater took 27 to 38 ms per 2,048-event reconnect replay on the Android emulator, a third of it the checksum. The
  header, window and sticky failure stay in TS; the app bundle has no JS inflater (check-release-bundle.mjs), and
  without the module a connection doesn't offer `deflate`, so the daemon sends plain text.

## `hoorse-secure-store`

`HoorseSecureStore.backend()` names where the values live:

- `"keychain"`: a generic password item through security-framework, on iOS and macOS, saved as
  `kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly`. On iOS this permits background reconnects while
  locked after the first unlock without syncing or restoring the item to another device. An existing iOS
  item saved without this setting picks it up on its next save. macOS's file-based login keychain accepts
  the attribute and ignores it.
- `"android-keystore"`: AES-256-GCM under a non-exportable `AndroidKeyStore` key, through JNI
  (`nsh::with_env`). The sealed value is kept in `filesDir/hoorse-secure-store/`, bound to its name as
  associated data. A value whose key is gone (after a restore) reads as null, so the host asks for its
  password again.
- `"none"` elsewhere.

`secureTokenStore(HoorseSecureStore, item)` (`secure-token-store.ts`) is the `TokenStore` over it. Each map
is one item under the service `hoorse`: `host-passwords.v1` and `route-headers.v1`, the saved hosts'
passwords and route headers (hosts/registry.ts). A map still in Storage (`core.hostPasswords.v1`,
`core.routeHeaders.v1`) moves out on the first read. Storage's copy is removed only once the secure store
holds it. A build the Keychain refuses for a missing entitlement (-34018: NSH's iOS development hosts)
keeps the map in Storage, saying so once.

**Channels.** Hoorse Beta ([UPDATE.md](../../../../../UPDATE.md#hoorse-beta)) runs beside Hoorse with a data folder of its own, and
`app-channel.ts` reads the channel back from that folder's name (`channelOfDataDir(process.dataDir)`).
`secureStoreFor` hands core `channelSecureStore(module, channel)`: the beta saves under `<service>-beta`
(`hoorse-beta`), so a host added there never reads or overwrites Hoorse's saved passwords
or route headers, and the stable channel gets the module itself, its names unchanged. Android's and the
iPad's betas are separate apps (their own files, Keystore key or keychain access group), so nothing clashes there.
Trustme ([UPDATE.md](../../../../../UPDATE.md#trustme)) knows its channel at build time (its `#trustme` import, not its folder)
and saves under `hoorse-trustme` the same way.

## `hoorse-local-daemon`

The Mac app's access to its local daemon's processes and files (`HoorseLocalDaemon`), linked on macOS only
(`nsh.json` `"targets": ["macos"]`) and loaded only there (`loadNativeModules().localDaemon`,
`loadLocalDaemonNativeModule()` for dev entries). NSH's runtime has no `child_process`, and its `fs` writes no
permission bits (src/features/system/README.md "The local daemon").

- `execFile(file, args, { env, argv0, timeoutMs, killSignal, maxBuffer })` never rejects: it resolves with
  `{ stdout, stderr, exitCode, signal, timedOut, maxBufferExceeded, spawnError }`. It does not insert a
  shell: callers run `hoorse daemon start|stop`, `launchctl list` or the login shell (`argv0` `-tcsh`) directly.
  The deadline and the output limit end the child with `killSignal`; a grandchild holding the pipes doesn't
  hold it up.
- `pidRunning(pid)` is `kill(pid, 0)`, and EPERM counts as running.
- `writeTextFile(path, text, mode?)` sets the mode (the owner record is 0600). The file calls fail as
  `"<CODE>: <message>"` (`EISDIR`, `EACCES`).
- `real()` is false in headless runs.

**The fake Mac.** Headless runs get `fake.rs` instead, installed by the driver before the app starts, so no
test runs a real process or touches a real file. A test drives it with
`app.fake("hoorse-local-daemon", method, args)` (fake.rs's table says what each method does); `persist`
makes the next app keep this Mac, as a relaunch. When seeding files, use `/Users/fake` as `HOME` and
`/Users/fake/Library/Application Support/Hoorse` as the app data directory. On the web, where no nshm is
linked, the settings dev entry's screenshots use a JS stand-in (src/features/settings/dev/web-mac.ts).

## `hoorse-android-task`

`HoorseAndroidTask` provides async `moveTaskToBack()` → `boolean`: `Activity.moveTaskToBack(true)` on the
activity the app shows in, run on the UI thread (`run_on_main_thread` and `presenting_activity`, through JNI), and
`startedFromHome()` → `boolean`: whether the activity's referrer (`android-app://<package>`) is the default home app
(`PackageManager.resolveActivity` of `MAIN` + `HOME` with `MATCH_DEFAULT_ONLY`). The crate's Cargo.toml declares
that intent in `android.queries`: Android 11+ answers a query only for apps the manifest names.
It is linked on Android only (`nsh.json` `"targets": ["android"]`); elsewhere `loadNativeModules()` leaves
`androidTask` `null`.

- It serves a Back nothing in the app consumed. NSH's own default for that press, `BackHandler.exitApp()`, calls
  `Activity.onBackPressed()`, which on Android 12 and later finishes a root activity whose task did not start from
  the launcher (a notification, a link, `am start -n`), and the state is lost. Moving the task to the background
  keeps the activity and its process.
- The JS side is `src/app/platform/leave-app.ts`: App.tsx gives it the module with `configureLeaveApp`, and
  `leaveApp()` calls it, then `BackHandler.exitApp()` only when the module is missing or answers `false`.
- `startedFromHome()` serves predictive back: the system's own Back moves a task to the background (with the back-to-home
  animation, which plays only while the window has no Back callback) only for a task the home process launched, so the
  app drops its root Back listener when this answers `true` (`systemBacksTask()`, `src/app/root.tsx`) and keeps it
  for any other start, including a shell `am start` with the launcher's own intent and flags. `false` when the module
  is missing, the referrer is unknown or the home app can't be read.
- Before the first render there is no listener, so a Back pressed while the app starts reaches NSH's
  `AppActivity.onBackPressed()` and can still finish a task not started from the launcher. This app can't
  override NSH's activity, so it accepts the gap.
- A headless run links the Mac's build, so the JNI path runs only on a device or an emulator: start the app with
  `am start -n` (not from the launcher), press Back on the root session list, and check that the process and the
  activity survive.

## Android backup

NSH can't exclude one file from Android's backup:

- Storage is one `storage.json` per app (`files/nsh/<app id>`) plus a `storage.log` beside it with the
  changes since the file was last written (an append log, NSH #5993; the file is rewritten when the log
  outgrows it and when the app quits), and the chat cache's files sit in the app's files too
  (`${dataDir}/opencode-tails`).
- The only backup option is `android.allowBackup` (NSH packaging.md "Backups"), for the whole app;
  `false` also writes data-extraction rules for Android 12+. `<application>`'s attributes stay NSH's,
  so an app can't name its own `fullBackupContent` or `dataExtractionRules` to leave one file out.

The secrets don't travel usefully: host passwords and route headers are in the secure store (service
`hoorse`), sealed under a non-exportable `AndroidKeyStore` key, so a restored copy on another phone can't
be opened and the hosts ask for their passwords again. `nsh.json` sets `"android": { "allowBackup": false }`,
which keeps all of it out, preferences and drafts too. Per-file exclusions need NSH to accept custom
backup rules. Backing up only part of Storage would also require splitting Storage across files.

## Secrets on the Mac

On macOS the Keychain item belongs to the signed binary. A development host signed ad hoc loses access to
it after a Rust rebuild, so use `nsh run --sign` (cli.md).

## Tests

Headless, one file at a time: `nsh test src/core/native/<file>.test.ts`.

- From `native/harness`, run `nsh test <file>` headless for `crypto.test.ts`, `secure-store.test.ts`
  (backend name only) or `fake.test.ts` (in-memory macOS store).
- In `native/harness`, run `../../scripts/device-test.sh ios device.test.ts` for the simulator or
  `../../scripts/device-test.sh android device.test.ts` for the emulator. With `--target`, the test file
  runs on the Mac and the harness app runs on the target, reporting results in Storage. The harness runs
  real Keychain or Keystore round trips only when `builtFor()` is `ios` or `android`; the Mac build skips
  them even when the runner presents itself as iOS.
- Run `cargo test` in `native/hoorse-crypto/core` for crypto vectors and in `native/hoorse-local-daemon`
  for process and filesystem tests (the login-shell test uses real zsh with a temporary `HOME`). The fake
  Mac is exercised by `src/features/system/dev/local-daemon.test.tsx` and
  `src/features/system/dev/system.test.tsx`.
