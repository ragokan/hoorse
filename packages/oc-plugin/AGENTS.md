# Working agreements

Read README.md first. Keep the plugin ID, RPC namespace and options compatible.
Use the host-provided Effect runtime; never bundle another copy.
OpenCode can load this module once per Location: state that must exist once per process lives on
`globalThis` under a versioned `Symbol.for` key (`src/runtime/service.ts`).

Claude pooling, its CLI and credential fixtures come from the pinned private cc-proxy dependency. Keep ownership, activation retries, native
session markers and Claude auth feedback under src/accounts/claude. See README.md for the
ownership contract. Reuse existing Bun/Node primitives in src/shared.

Dependencies run one way: Hoorse → opencode-improved → cc-proxy. This package may depend on
cc-proxy and never on Hoorse: no import, no package dependency, no copied Hoorse code. Hoorse is
built on this package and reuses its logic, so logic both need lives here; logic this package and
cc-proxy both need lives in cc-proxy and is imported from it.

OpenCode loads hosts' clones of this repository as a plugin and watches their source. Never edit,
pull, check out, install or build inside a loaded clone; use a worktree or a separate clone.

Never run bare `opencode`, point tests at installed services, or use real account
credentials. Use `test-utils/opencode.ts` and its cached test binary; fake model and
file-backed credential fixtures isolate HOME, XDG state, database and ports.
Never restart installed services without explicit authorization.

Run one affected file at a time with `bun test --isolate ./src/path.test.ts`.
Use `bun scripts/ci-local.ts` for broader runs. Run `--full` before pinning a release.
Always run `npm run typecheck`, `npm run lint` and `npm run format:check` after edits.
Format through `npm run format`; ask before adding dependencies.
Never add, restore or re-enable GitHub Actions workflows or self-hosted runners: GitHub bills
runner minutes and the account is at its limit. See [Local CI](README.md) for the on-demand gate.
Define outside-input shapes as ArkType Types in `src/**/*.schema.ts` and import validators from
`#aot/…`; `aot/` is generated and gitignored (`bun install` runs `prepare`, `npm run aot` forces it). Only `*.schema.ts` and `arktype.config.ts`
import `arktype`; lint enforces it. Keep `arktype.config.ts` identical to cc-proxy's.
Preserve other work and avoid unrelated refactors.
