# Trustme

Trustme is a third build of the Hoorse app, for one household: its own name, icon, storage and Keychain names
([identity](../UPDATE.md#trustme)), its own daemon, and its own OpenCode instance whose Agents do non-coding work.
Hoorse and Hoorse Beta never contain Trustme's code.

## Build-time removal

Trustme's app code lives in `packages/app/src/trustme/` and is reached only through the app's `#trustme` import
(`packages/app/package.json` `"imports"`):

| Condition        | Module                 | Who resolves it                                                                    |
| ---------------- | ---------------------- | ---------------------------------------------------------------------------------- |
| `hoorse-trustme` | `src/trustme/index.ts` | NSH, for the manifest `scripts/channel.mjs trustme` makes (it adds the condition)  |
| `source`         | `src/trustme/index.ts` | `nsh check`: the app's tsconfig sets it, so every check type-checks Trustme's code |
| `default`        | `src/trustme/off.ts`   | NSH for Hoorse and the beta, Bun, and `nsh test`: `export const trustme = null`    |

Shared code reads `trustme?.…` once, where a module loads (theme presets, the desktop profile, deep link schemes,
local daemon discovery); never in a render or an event path. Keep Trustme's values in `index.ts`, so Hoorse's bundle
holds none of them. A test of Trustme's own code imports `src/trustme/index.ts` directly, since test runs resolve the
stub.

`packages/app/scripts/check-release-bundle.mjs` (CI's release bundle job) builds both: Hoorse's bundle fails with any
`src/trustme/` module but the stub, or with the marker string `index.ts` holds, and Trustme's bundle fails without
them, so a condition that stopped working can't pass the first check unnoticed. It swaps the Trustme manifest in for
its build and puts `nsh.json` back on every way out.

Trustme's theme file, `packages/app/trustme-theme.json`, comes from the same code as `theme.json`:
`bun --conditions hoorse-trustme src/ui/appearance/generate-theme-json.ts`.

## OpenCode instance

Trustme's Agents run in a second OpenCode service on the Trustme host, beside the coding one and sharing nothing with
it but the binary and the host's Claude pool. `trustme/instance/config.ts` writes its files under one root: the
isolation of opencode-improved's `openCodeEnvironment` (its own HOME, four XDG roots, `OPENCODE_CONFIG_DIR`,
`OPENCODE_DB`), its own port (49375) and launchd label, and an `opencode.json` that loads two local plugins, never one
from a URL: the host's live opencode-improved, the one its coding OpenCode loads (`~/coding/hoorse-live/packages/oc-plugin`),
and `trustme/opencode-plugin` from Trustme's own Hoorse checkout. A Trustme update moves only that checkout; the live
plugin moves only in its own update step ([UPDATE.md](../UPDATE.md)).

Only one OpenCode on a host may own the Claude pool ([accounts](accounts.md)). The instance sets
`OPENCODE_IMPROVED_CC_PROXY_OWNER=0` and gives opencode-improved a cc-proxy root of its own whose `config.json` names
the host's pool as `remotePool`, so it starts no cc-proxy and launches Claude against the pool. The pool key goes into
that root's `secrets/` at install; the generator never copies secrets.

`trustme/opencode-plugin` is the one Trustme plugin. It adds the `trustme` Agent and makes it the default, and
imports only types, so OpenCode loads it from Trustme's checkout with no install. A test keeps it out of
`scripts/opencode/`'s coding config. Its tests and the generator's run in the local gate's OpenCode harness job.

Settings sets what the household pays for without anyone reading it back. A provider key from Settings → Providers goes to
`<root>/providers.json` and to the instance's `opencode.json` (`providers.<id>.settings.apiKey`), which OpenCode reloads
on change; no reply carries a key, and a provider's Test is a free call. Each person connects their own Google account
for the plugin's Gmail and Calendar tools: the daemon starts the OAuth flow with the host's client
(`<root>/google/client.json`, also used by `trustme/instance/google.ts`) and takes Google's answer at the client's
redirect address on the tunnel host, from the same person's browser.

## Web shell and PWA

Trustme's web shell is the same app built for NSH's web target with `scripts/channel.mjs trustme`; it is served
same-origin by the Trustme daemon behind Access instead of pairing:

- `trustme/web/build.mjs` runs `nsh package App.tsx --target web` with the Trustme manifest, checks the bundle's
  Trustme marker, normalizes `manifest.webmanifest` (`start_url`/`scope` `/`, Ink background `#1b1c1e`, theme colour
  `#1a73e8`), injects `/trustme-pwa.js` into `index.html` and writes `sw.js` with the Trustme 192/512 icons. The
  default output is `packages/app/artifacts/web/trustme`; the early deploy uses `--out ~/.trustme/web`.
- The app side lives only under `packages/app/src/trustme/web/` and is reached through the `#trustme` import's
  `web` hooks (`installE2ee`, `adopt`). `installE2ee` hands the shared encrypted-route code the pure-JS
  `nobleE2eePrimitives`; `adoptBootstrap` reads `/trustme/bootstrap.json` and upserts the same-origin host
  (`ws(s)://<page host>/ws`, key, `serverId`, label `Trustme`) before the first frame. The encrypted route dials
  `/ws/e2ee`; there is no plaintext fallback.
- `trustme/web/static/trustme-pwa.js` runs in the page's own realm and registers `/sw.js` on load. Registration from
  the NSH web app module fails with `InvalidStateError`, so keep it in this external deferred script.
- `trustme/web/static/sw.js` handles `push` (`{ title, body, data: { serverId, sessionID } }`, bounded fields, 512/192
  icons as icon/badge, tag per session) and `notificationclick` (focus or open `/h/<serverId>/s/<sessionID>`). It does
  not cache the shell; `index.html` is served no-cache and hashed assets are immutable.
- `trustme/web/web.test.ts` builds the real site into a temp directory and runs a fake daemon (static files,
  `/trustme/bootstrap.json`, encrypted `/ws/e2ee` using the shared server handshake and noble primitives) against
  headless Chrome at a phone viewport. It asserts the encrypted handshake, no plaintext `/ws`, the bootstrap request,
  the saved host, manifest/icons/theme, service-worker registration and no horizontal overflow.

Browser Web Push subscription is waiting on contract additions: a VAPID public key in `/trustme/bootstrap.json` (or a
sibling endpoint) and a Web Push subscription register/unregister RPC carrying `{ endpoint, keys: { p256dh, auth } }`,
separate from the Expo push token messages. The notification permission prompt, subscription refresh and unregister
hook in `trustme/daemon`'s push storage follow those additions. Existing VAPID keys must be preserved outside the repo;
none live in this repository. The early deploy's UI is Hoorse's own projects-as-agents shell; the Trustme Dashboard and
builder Agent screens are separate tracks.

In a browser a GenUI widget card loads the daemon's sealed `/genui/frame` by URL, on the page's own origin. A page
given as HTML would inherit the shell's `script-src 'self'` and lose NSH's bridge when the frame writes the widget in
([MEMORY.md](../MEMORY.md)). The card names that origin through `allowOrigin`; the frame's messages reach the player's
page tagged with the card's own tag. The web frames tests load the frame from `trustme/daemon/genui/dev-frame-server.ts`
instead, as NSH's dev server has no `/genui/frame`.

`allowOrigin` needs `"runtimeOrigin": true` in `nsh.json`'s `capabilities.webview`: NSH refuses a web view any host
`webview.hosts` does not list, and the shell's origin is known only at run time. The grant exists for Trustme's web
widget frames alone. Hoorse carries it because both builds and the tests share one `nsh.json`, but no Hoorse code sets
`allowOrigin`, so its web views still load no page by URL (`webview.hosts` is empty).

## Packaging and notification resources

`scripts/channel.mjs trustme` supplies the identity, icons, theme, Android launch screen, local-network text and the
`hoorse-trustme` condition to every package target. `scripts/package-macos.sh --trustme`, and
`scripts/package-mobile.sh {android,ios-device,ios-simulator} --trustme` take `--beta-build N` to follow the beta train;
without it they carry Hoorse's version and build. Mac and iOS get their own dark icon variants through
`scripts/app-icon.mjs`; Android's adaptive and monochrome icons come from the manifest.

Trustme's Android notification icon and colour are in `ext/hoorse-push`: `android/build-res.sh` packs both channels'
drawables and colours into `android/libs/hoorse-push-res.aar`, `Cargo.toml` refers to them through the app manifest
placeholders `${push_icon}` and `${push_icon_color}`, `nsh.json` sets Hoorse's values and the Trustme channel
manifest overrides them with `trustme_notification_icon` and `trustme_notification_icon_color`. `HoorsePush.java` reads
those manifest meta-data resource ids for both FCM's background display and its foreground builder, so no channel colour
is hardcoded; `android/build-glue.sh` rebuilds the jar. `scripts/channel.test.mjs` checks the AAR contents, the colour
values and the placeholder wiring. The Android package script compares the installed package's signing certificate
before any Trustme install-over and never uninstalls; iOS device builds are never installed by the script.

## Beta train and devices

The Trustme train scripts live in `trustme/web/beta-train/` ([README](../trustme/web/beta-train/README.md)):
`trustme-train.sh [--dry-run|--guards-only] <sha> [<n>]` builds unsigned Trustme apps on the build host through
`rb.sh`, signs on the sign host, verifies with `verify-trustme.sh`, installs on the configured Macs and Android
devices, and writes a receipt. They are separate from the Hoorse Beta train scripts under `~/.local/state/hoorse/beta1`
(which are not edited here) and never build, quit, replace or touch Hoorse, Hoorse Beta or their data.

- Mac (`trustme-mac.zsh`): replaces `/Applications/Trustme.app` in place, same bundle id and data folder; the data
  folder is archived to the backup directory first, the previous app is moved aside (last 3 kept), a running Trustme
  is quit gracefully and relaunched in the background, a quit app stays quit, never downgrades. `PROBE=1` checks
  without changing anything.
- Android (`trustme-android.zsh`): `adb install -r` only, never uninstall. Before installing over an existing
  `com.ragokan.trustme.nsh` it compares the installed APK's signing certificate with the new APK's (`apksigner`);
  a mismatch or unreadable certificate refuses and leaves the old app untouched (ask the manager). It never
  downgrades; a same build is a no-op; `firstInstallTime` must stay unchanged.
- iOS: `sign-trustme-ios.sh` signs the unsigned app with the team's wildcard development profile for verification;
  the train never installs the IPA and never unlocks the iPad.
- Host-specific values (build/sign host, team, identities, keystore, profile, iPad UDID, install hosts and Android
  serials, Firebase config path) are read from `TRUSTME_TRAIN_ENV` outside the repo; nothing real is committed.
  `trustme/web/beta-train/sandbox.test.sh` exercises the Android certificate guard and the train's guards with
  stubs and touches no device; the real train has not been run.

## Install

The install scripts live in `trustme/install/` and run with Bun from Trustme's checkout before its dependencies are
installed; [the README there](../trustme/install/README.md) lists each script's flags, exit codes and checks. The
shared exit codes are 0 ok, 1 failed, 2 usage, 3 refused and 4 no tunnel API token (dashboard steps follow).

Fresh host order: clone Hoorse into `~/.trustme/hoorse` at the release SHA, `refresh.ts --sha <sha>`, `bootstrap.ts`
(the instance), `daemon.ts --hostname <host>` once the daemon entry exists, `checks.ts --hostname <host>` (all checks
must pass), then `tunnel.ts --to-daemon --hostname <host>` with account and tunnel ids from the host config.
`tunnel.ts --rollback` points the same rule back at the old daemon. `bootstrap.ts` and `daemon.ts` compare generated
files with the installed ones: with the same inputs they change nothing, and a difference while the job is loaded
is refused unless `--restart`.
