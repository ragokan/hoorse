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
builder Agent screens are separate tracks, and the sealed `/genui/frame` widget page is not part of this shell yet.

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
