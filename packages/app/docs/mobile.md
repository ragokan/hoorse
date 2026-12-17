# One app for the Mac, iPad and Android

One NSH UI bundle serves all three; native packages are built per target. The Mac app shows the wide layout and runs its local daemon while open. The iPad, full screen and in Split View, shows wide at ≥ 600 pt and compact below. An Android phone shows compact; Android tablets use the same width rule without a separate target. An iPhone gets the compact layout and is not a target of its own.

[nsh.json](../nsh.json) sets the deployment requirements: iOS and macOS minimum 27.0, Android target SDK 37. iPhone supports portrait and upside-down portrait; iPad supports all orientations.

NSH Storage keeps one `storage.json` per app, with the changes since it was last written in a `storage.log` beside it (an append log, NSH #5993), and Android's backup switch is app-wide. Hoorse opts the whole app out of Google backup (`android.allowBackup: false`): after a restore or on a new phone, hosts, passwords, cached chats, preferences and drafts all start fresh. See [src/core/native/README.md](../src/core/native/README.md).

## The platform contract

Owner: src/app (`src/app/platform/form-factor.ts`, re-exported from `src/app`). Everyone else reads it; nobody re-derives it.

- `isCompact()`: reactive window-width check (< 600 pt, `MD_BREAKPOINT`), not UIKit's size class.
- `isNative`: `platform.os` is `"ios"` or `"android"`; `isDesktop` is `!isNative`. `isIOS`, `isAndroid` and `isMacOS` check for their respective OS values.
- `isPhoneIdiom`: `platform.idiom === "phone"`, decided once at startup: iPhone and Android phones, not iPad, tablets or the Mac. Phones draw text weights 50 heavier (`src/ui/design/weights.ts`, bound by the appearance store).

Rules for a platform branch:

- **Styles.** `nsh.json` `tailwind.breakpoints` sets `sm: 576`, `md: 600`, `lg: 992`, `xl: 1200`. `max-md:` is the compact layout; `pointer-coarse:` / `pointer-fine:` are touch vs. mouse; `ios:` / `android:` are the platform. `bySizing` values come from src/ui's sizing helper, not hand-picked numbers.
- **One bundle.** Platform differences are runtime branches on the contract above, or a small module chosen at runtime.
- **Desktop-only APIs** (windows, application menu, title bar, tray) do nothing on iOS and Android. Preserve existing touch alternatives to keyboard shortcuts and hover.
- **Touch.** No hover on phones. Use press or long-press for hover affordances supported on touch: tooltips open on press, and row actions use long-press or swipe.
- **Never fork a feature.** One component with branches, not a second "mobile" copy. Each feature folder owns its own compact and native branches.

The shell (`src/app`) owns shared navigation, panel gestures, Android Back and safe areas. `src/ui` owns shared touch primitives and sizing; `src/core` owns encrypted relay connectivity, lifecycle reconnects and secure storage.

## Native modules and push

- Encrypted routes require `hoorse-crypto` (X25519 and ChaCha20-Poly1305, checked against known answers on first use; no JS fallback). `hoorse-secure-store` keeps host passwords and private route headers in Keychain on iOS/macOS (service `hoorse`, readable after first unlock on that device only) or in an AndroidKeyStore-backed store. Builds without a linked backend, such as web, use Storage. See [src/core/native/README.md](../src/core/native/README.md).
- Android push uses native FCM (`ext/hoorse-push`) and an Expo push token. iOS does not register for push. See [src/features/push/README.md](../src/features/push/README.md).

## Testing

No window may open on the Mac's screen. Run one test file at a time, in the foreground. Inspect any screenshots the run produces.

- **Headless** (every PR): `open(entry, { platform, width, height, safeArea })`.
  - Mac: `platform: "macos"`; `--target web` screenshots.
  - Android phone: `platform: "android"`, 412 × 915, `safeArea: { top: 24, bottom: 24 }`.
  - iPad: `platform: "ios"`, 834 × 1194 portrait and 1194 × 834 landscape, `safeArea: { top: 24, bottom: 20 }`.
  - iPad Split View: `platform: "ios"`, 375 × 1194 (compact).
- **Devices go through `scripts/device-test.sh ios|android|phone <file> [nsh test args]`**, never `nsh test --target` by hand. It takes one lock per device (`$TMPDIR/hoorse-nsh-device-<target>.lock`, for example `hoorse-nsh-device-phone.lock`), so one run at a time, boots the device headless if needed, and runs `nsh test --target <target> --device <id>` in a mirror checkout. The target's Rust workspace stays in its mirror, so it never clobbers the main tree's (NSH keeps one Rust workspace per app, and the targets link different crates). `artifacts/` (git-ignored) is copied back afterwards.
  - `ios`: the available simulator named "Hoorse NSH iPad" (iPad Pro 11-inch) on the host the script runs on, found by that name (`ios_simulator_udid` in `mirror.sh`), real UIKit, no Simulator.app window. When the host has none, the script exits 4 and prints the `xcrun simctl create` command.
  - `android`: `emulator-5554`, the AVD `hoorse-nsh-phone`, started with `-no-window`.
  - `phone`: a physical Android phone named by `HOORSE_PHONE_ADB`, its adb service name (it runs as the `android` target). Use it only when the maintainer has allowed it: the script needs `HOORSE_PHONE_WINDOW_END`, the epoch second the granted window ends, and refuses without it and once the time has passed.
  - Keep device identifiers out of the repository: set `HOORSE_PHONE_ADB`, `HOORSE_PHONE_WINDOW_END`, `HOORSE_IPAD_UDID` and `HOORSE_APPLE_TEAM` in the environment or in `~/.config/hoorse/devices.env`, which the scripts source when it exists ([host and device settings](../../../docs/development.md#host-and-device-settings)).
- **`scripts/mirror.sh`** is what both scripts source. `mirror_sync <name>` rsyncs the app into `~/.cache/hoorse/nsh-mirrors/<name>/app` (`HOORSE_NSH_MIRRORS` overrides the root). Each target links its own sibling `client` package and the app's `node_modules` from the source checkout. The app mirror keeps `.nsh/` and the Rust `target/`; `.secrets/`, `spike/` and `.git` are excluded.
- **Packaging**: `scripts/package-mobile.sh ios-simulator|android|all [--no-install]` builds in a mirror per target. Unless `--no-install` is set, it installs under the same device lock and saves a launch screenshot in `artifacts/mobile/package/`. For `android` and `all`, the Firebase preflight runs before any target: `GOOGLE_SERVICES_FILE` supplies an absolute path, otherwise it defaults to `~/.config/hoorse/secrets/google-services.json`, outside the repo, so every build host needs its own copy. Missing config stops packaging unless `HOORSE_NSH_ALLOW_NO_PUSH=1`. See [src/features/push/README.md](../src/features/push/README.md). `android --device <serial>` installs on another running emulator instead (`emulator-5560`: the AVD `hoorse-nsh-push`, a Google APIs image, the one that has Play services for FCM), and `--device phone` on the physical phone (same variables and window as `device-test.sh phone`). Never use `nsh package --run`: it installs on the first device adb lists, which can be a personal phone.
- **A physical iPad** (`HOORSE_IPAD_UDID`, signed with the team in `HOORSE_APPLE_TEAM`): packaged, signed builds (`scripts/package-mobile.sh ios-device --install`). NSH v0.10.0 can also run `nsh test`/`nsh run --target ios --device <name|UDID|CoreDevice id> --sign <identity> --profile <file>` on a paired iPhone or iPad ([NSH #6090](../../../docs/nsh-upstream-issues.md), fixed by #6114), but Hoorse's `device-test.sh` and `mirror.sh` still drive the simulator only. Touch only Hoorse's own app. iOS refuses an in-place install across Apple teams: before switching teams, copy out the app's data container and restore it after reinstalling. Keychain items do not transfer, so saved host passwords and route headers must be entered again.
- **Native modules**: from `native/harness` (a small app that links `hoorse-crypto` and `hoorse-secure-store`), `../../scripts/device-test.sh ios|android device.test.ts` opens the harness app on the device and reads what it reports; headless `nsh test` there runs the crypto checks, and the secure store answers from memory (its fake), so no test touches a login keychain.
