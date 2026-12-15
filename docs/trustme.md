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
