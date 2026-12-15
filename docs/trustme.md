# Trustme

Trustme is a third build of the Hoorse app, for one household: its own name, icon, storage and Keychain names
([identity](../UPDATE.md#trustme)), its own daemon, and its own OpenCode instance whose Agents do non-coding work.
Hoorse and Hoorse Beta never contain Trustme's code.

## Build-time removal

Trustme's app code lives in `packages/app/src/trustme/` and is reached only through the app's `#trustme` import
(`packages/app/package.json` `"imports"`):

| Condition        | Module                  | Who resolves it                                                                      |
| ---------------- | ----------------------- | ------------------------------------------------------------------------------------ |
| `hoorse-trustme` | `src/trustme/index.ts`  | NSH, for the manifest `scripts/channel.mjs trustme` makes (it adds the condition)    |
| `source`         | `src/trustme/index.ts`  | `nsh check`: the app's tsconfig sets it, so every check type-checks Trustme's code    |
| `default`        | `src/trustme/off.ts`    | NSH for Hoorse and the beta, Bun, and `nsh test`: `export const trustme = null`       |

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