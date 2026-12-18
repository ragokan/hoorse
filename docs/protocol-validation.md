# Protocol validation

Hoorse validates with [ArkType](https://arktype.io) and precompiles validators with `@ark/aot` at
build or load time. Shipped programs must not include the schema parser or compile schemas at runtime. ArkType owns schema
authoring and inferred types. Native OpenCode bodies remain OpenCode-shaped; do not rebuild their
entire schema tree in the Hoorse envelope.

## Runtime path

`packages/protocol/src/validation/ws-outbound.ts` validates an inbound frame with one call to
`WSOutboundMessageSchema`. The `session` envelope groups daemon messages and does not identify an
OpenCode conversation. Error paths start at the envelope (for example, `message.payload...`).
Do not normalize, repair or validate the successful result again.

Keep each nested object a function of its own in the precompiled union: one function for the whole
protocol made V8's Maglev tier spend about 800 MB and seconds compiling it. The regression suite
caps each compiled unit at 1 MB.

A validator returns a new object where it deleted an undeclared key or applied a default, and
shares every value it left unchanged with its input. Copy before you mutate a parsed array.

## Configuration

`packages/protocol/arktype.config.js`, exported as `@hoorse/protocol/arktype.config`, is the one
ArkType configuration for every program. It deletes undeclared keys and lets an optional key hold
`undefined`. Import it first in every module that creates a Type, by that specifier even inside
protocol, so each runtime loads the one file. Each package's `ark.json` names it and sets
`optimize: "speed"`.

## Precompiling

Precompile from TypeScript source, never from `dist`: the precompiler reads type
annotations to tell a value from a Type, and `tsc` output has none. On `@ark/aot` 3.0.5 the client's
`dist` also overflows the precompiler's stack. Reserve `dist` for type declarations and Node
fixtures. Bun reads workspace packages through the `bun` condition.

`ark emit` reads the compiler API of TypeScript 5.5 to 6, which TypeScript 7 does not export. The plugin's
`scripts/aot.ts` reads it from `typescript-6` (an alias of TypeScript 6 in the plugin's dependencies) and passes
`--checker tsjs`: without the flag, `ark declare` picks the native checker when TypeScript 7.1 is installed, and
its API needs Node's child process handles, which Bun lacks. cc-proxy's install-time `prepare` runs
`ark emit --declare` the same way, and its pinned commit does not pass the flag, so `bun install` fails with
TypeScript 7.1. The root `patchedDependencies` entry for cc-proxy (`patches/`) adds `--checker tsjs` to its
`scripts/aot.ts`; drop the patch with the cc-proxy pin that carries the flag.

A precompiled module embeds checks from imported Types it composes. If you cache precompiled
output, invalidate dependent modules when a composed Type changes.

| Runtime                        | Precompiled by                                                                    |
| ------------------------------ | --------------------------------------------------------------------------------- |
| `bun test`                     | `scripts/arktype-preload.ts`, first in each `bunfig.toml` test preload            |
| Daemon and CLI run from source | the same preload: server and cli `bunfig.toml`, `--preload` in `sourceExecArgv()` |
| Daemon binary                  | `precompile.bun()` in `scripts/build-binaries.ts`                                 |

For the NSH app, `packages/app/scripts/precompile-protocol.mjs` emits a gitignored tree from
`packages/protocol` and NSH selects it with `hoorse-nsh-aot`. See
[workspace package builds](development.md#workspace-package-builds).

The daemon binary build resolves with the `production` condition, which `@ark/aot`'s bundler plugin
reads as a production build: it prunes members nothing reads and leaves out its development checks.

Each daemon process Bun runs from source takes the preload explicitly: `daemonLaunchCommand()` and
`dev-runner.ts` pass `--preload`, since a bunfig applies only in the directory Bun starts in. So
does a test that starts the CLI or daemon source from any other directory, like its temporary home.
The preload reads the nearest `ark.json` up to the checkout, or the checkout's own, and loads only
the checkout's TypeScript and protocol's `arktype.config.js`: a Bun runtime plugin can't hand a
module back as CommonJS, so a CommonJS `.js` or `.cjs` file it loaded would load empty.

Other Bun-compiled executables, such as OpenCode and cc-proxy, can read the bunfig in their
starting directory. If launched from `packages/server` or `packages/cli`, they can load the
preload, which leaves them alone.
Hoorse's own binaries read no bunfig, `.env`, tsconfig or package.json where they start
(`scripts/compiled-executable.ts`).

Write definitions the build accepts. A Type lives in a module-level `const`; compose Types only
inside definitions; never reflect on one at runtime (`.json`, `.expression`, `Object.keys(T)`,
`.shape`). Disable introspection `members` in `ark.json`; don't rely on per-module pruning to
infer use across modules. Keep a list you need at runtime in an `as const`
array and build the Type from it with `type.enumerated(...LIST)`. A refused definition fails the
test run with the file, line and fix; `bunx ark check <files>` from the package lists refusals
without running anything. A runtime island (`// @ark-runtime`) ships ArkType's parser in that
bundle: don't add one without review. Pin `arktype` and `@ark/aot` to the same exact version and
upgrade them together.

Text a person reads keeps its words. Where a refusal reaches the app's UI, give the node its message
(`.configure({ message })`) or map the failure where it is shown. Pin the text in a test.
ArkType's own summaries are for logs, the CLI and developer diagnostics; list a change there in
the CHANGELOG.

`.allows()` checks without morphs and returns no data, so use it only where any morph's result
doesn't matter. In ArkType 3.0.10, while undeclared keys are deleted, as Hoorse's config does, a
narrow on an object, array or tuple becomes a morph, so `.allows()` skips it even on a containing
record, array, union or parent object, whatever that parent declares. Calling the Type still runs
the narrow. In a Type read through `.allows()`, give each narrowed object
`"+": "ignore"` (or `"reject"` where it was strict), and call the Type instead where an array or
tuple carries the narrow.

Reuse the shared definitions in `packages/protocol/src/arktype.ts`: `JsonValue` and
`codePointLength` for limits in code points rather than ArkType's UTF-16 units. Outside wire
schemas, `orElse` returns the same fallback instance on each validation failure. To also handle
a missing key, declare `.default(fallback)` (or `.default(() => fallback)` for objects and arrays).

## Bundle guard

Precompiled builds must resolve `arktype` to `arktype/runtime`. Check for the full parser or
schema compiler at build time and assert precompilation at startup:

- `scripts/check-arktype-bundle.ts` scans a bundle for message text only the parser and compiler
  hold; `scripts/build-binaries.ts` runs it on its output. A text search for `new Function` can't
  serve: `arktype/runtime` keeps an unused eval probe. The NSH local CI release build also checks
  its source map for one shared AOT generation and one ArkType runtime.
- Call `assertPrecompiled()` (`@hoorse/protocol/precompiled`) at startup in the NSH app, CLI and
  daemon, before validation. Only `arktype/runtime` exports the flag it reads, so a program loaded without the
  precompiler fails as it starts. The flag's name carries the ArkType version
  (`precompiledForArktype_3_0_10`); on each upgrade, rename it in `precompiled.ts` and its test.

## Regression tests

`packages/protocol/tests/validation/ws-outbound.test.ts` runs `ws-outbound-shadow.ts` under
ArkType's shadow mode, which builds each Type both precompiled and with ArkType and throws where
their results, errors or members differ, for invalid payloads of every session message type.
The suite also bundles `ws-outbound.ts` through the precompiler to check the per-unit size limit.
Use this suite when changing schemas or upgrading ArkType. Do not replace the comparison with assertions
that repeat the new implementation.

## Schema purity

Keep wire schemas structural: no `.pipe()` morphs or `orElse` fallbacks. Normalize at an explicit
consuming boundary. Give every member of a message union a literal tag, so the compiled union
switches on it; ArkType finds the shared key itself. Defaults belong on primitive leaves, not large
containers. Follow [protocol compatibility](protocol-compatibility.md) for wire evolution.
