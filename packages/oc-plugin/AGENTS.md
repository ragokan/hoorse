# Working agreements

This is hoorse-oc-plugin (oc-plugin), `packages/oc-plugin` in the Hoorse repository; Hoorse's
[CLAUDE.md](../../CLAUDE.md) applies too. Read README.md first. Keep the plugin ID, RPC namespace,
options and the other [runtime identities](README.md) compatible.
Use the host-provided Effect runtime; never bundle another copy.
OpenCode evaluates the plugin once per process and runs its `setup` once per Location (`src/entry.ts`), so Locations
share module values: what one registers in them must go when it closes, without switching off another's. A development
entry or a test can load a second copy: state that must exist once per process lives on `globalThis` under a versioned
`Symbol.for` key (`src/runtime/service.ts`).

Claude pooling, its CLI and credential fixtures come from the pinned private cc-proxy dependency. Keep ownership, activation retries, native
session markers and Claude auth feedback under src/accounts/claude. See README.md for the
ownership contract. Reuse existing Bun/Node primitives in src/shared.

Dependencies run one way: Hoorse → oc-plugin → cc-proxy. This package may depend on
cc-proxy and never on Hoorse: no import, no package dependency, no copied Hoorse code. Hoorse is
built on this package and reuses its logic, so logic both need lives here; logic this package and
cc-proxy both need lives in cc-proxy and is imported from it.

OpenCode loads this package from hosts' live Hoorse checkouts (`~/coding/hoorse-live`) at its next start, and starts
the Claude launcher from there at any time. Never edit, pull, check out, install or build inside a loaded checkout; use a worktree
or a separate clone.

Never run bare `opencode`, point tests at installed services, or use real account
credentials. Use `test-utils/opencode.ts` and its cached test binary; fake model and
file-backed credential fixtures isolate HOME, XDG state, database and ports.
Never restart installed services without explicit authorization.

Run one affected file at a time with `bun run test ./src/path.test.ts` (a private home), or
`bun run t -- packages/oc-plugin/src/path.test.ts` from the repository root. Broader runs go
through Hoorse's gate (`bun scripts/ci-local.ts`). Always run `bun run typecheck` and
`bun run lint` here and `bun fmt --check` at the root after edits; ask before adding dependencies.
Define outside-input shapes as ArkType Types in `src/**/*.schema.ts` and import validators from
`#aot/…`; `aot/` is generated and gitignored (`bun install` runs `prepare`, `bun run aot` forces it). Only `*.schema.ts` and `arktype.config.ts`
import `arktype`; lint enforces it. Keep `arktype.config.ts` identical to cc-proxy's.
Lint is type-aware against `@types/bun` 1.4.4, with `typescript/await-thenable` off for the package (those typings
call `expect(x).rejects` void); keep every such `await` in tests. Fake the wide `Plugin.Context` with
`standIn<Plugin.Context>({...})` from `test-utils/stand-in.ts`, not a cast.
Preserve other work and avoid unrelated refactors.
