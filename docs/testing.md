# Testing

Test the public behavior at the boundary you changed. For a bug, make the regression fail for
the reported reason before fixing it. Work in small red/green slices.

Keep useful regression tests. Before deleting duplicate coverage, identify the surviving test
through the same boundary and show it fails when that boundary is broken. Tests of a deleted
feature go with the feature. A flaky test needs a root-cause fix, not removal.

## Determinism and evidence

Use real temporary files/databases and explicit gates for races. Wait for the effect you assert:
a model finishing does not mean the app has received its events or painted a row. Prefer observed
frames, source notifications and visible UI over fixed sleeps. Fail on an unexpected path rather
than conditionally skipping an assertion. Gate competing updates until the assertion. Step to
observed milestones, not layout-dependent callback counts, and stop at the tolerance you assert.

Wait until a menu is placed and interactive before clicking ([placement](floating-panels.md#avoid-the-two-measurement-flash)).
Scroll pointer targets into reach and check that they can receive input. If a virtual row has a
focus proxy, wait for its body to unmount before focusing the proxy. For Tab-order tests, move the
pointer away and wait for hover-only actions to leave; test the hover/focus handoff separately.

A fake clock can freeze animation frames without stopping real WebSocket delivery. Wait for the
first content frame before pausing a session-opening test. To simulate received silence, gate old
streams and drain already-forwarded frames before advancing. Assert immediate wake transitions
with timers paused. Step through passive backoff only to the first dial, then let the real
handshake reply arrive before advancing past its deadline.

A fixture with a fixed date needs a fixed clock, or a date taken from now. A retention window on the
real clock turns the date into a deadline: the daemon problem store drops an error a month after it
was last seen. To find these, preload a clock shifted forward that keeps ticking and run the files
with fixed dates.

Create temporary roots with `mkdtemp`. Cleanup may remove only that run's exact created directory,
never `/`, `/tmp`, `$TMPDIR`, `$HOME` or a symlink. A shared temp-root value is not an owned fixture.

Tie cleanup to the scope with a `using` declaration: `using _removal = removeAfter(dir)`
(`test-utils/remove-after.ts`), `await using x = closing(x)` for anything with `close()`, and
`await using server = stopping(server)` for a `Bun.serve` server (`test-utils/closing.ts`). Spies
are `using` too. Disposal runs in reverse declaration order, also when an assertion throws, so
declare what must close last first. Keep a `try/finally` only for cleanup that is more than a close
or a removal.

## Test doubles

Do not mock away the transport, native runtime or persistence whose behavior you need to prove.
The [OpenCode harness](#opencode-harness) runs a real service with isolated state; its
[fake model](#fake-model) stands in for the upstream model, so no model account is needed.

## Fallible user actions

Every fallible user action needs visible pending, success and failure behavior. Test recovery in
the same context. Logs alone are not user feedback. Inspect screenshots. [qa.md](qa.md) owns the
evidence/platform bar.

## Traps when writing tests

- `src/app/idle-wakeups.test.tsx` pins how many timers wake a visible idle app, and only the merged gate runs it
  against every feature at once. A new poll shares an existing timer or moves the pin in its own commit with the
  reason: run that test on any branch that adds a poll or a timer.
- A notification has to name its audience, not just its event. A subagent is a session like any other
  to the daemon's push and the desktop's notifier, so each new attention source (the `needs_user` push,
  `32e31cc`, removed since: Attention is quiet) paged the user for a child until it read `parentID`. Route a child's attention to its
  root: a subagent has no `needs_user` tool or Work card, a permission or human-only form pages once under
  the root's name, a question goes to the parent agent ([notifications](notifications.md)). Test a
  new push with a child and a root side by side.
- OpenCode (2.5.1, 2.6.0) cannot hide a project: `project.update` has no `archived`, and only its sweep sets it.
  Hiding is Hoorse's `projects.hide` set; throwaway folders are the plugin's `temporary` mark
  ([data model](data-model.md#plugin-storage)). The oc-plugin harness runs OpenCode with `HOME` set to its
  root and `TMPDIR` to `<root>/tmp`, so only a project under `<root>/tmp` is throwaway there: one at
  `<root>/x` sits in the home folder, whose own segments never count.
- Restart a private native-smoke fixture after merging daemon changes: a surviving driver keeps
  its loaded plugin allowlist and can reject methods the rebuilt app uses.
- After an NSH update, check that the app test cache still sees what a test opens: under
  `~/.cache/hoorse/test-results/obs/headless/`, a test that calls `open()` must list its `entries`, and `sourcePaths` must hold the
  app's files. It parses NSH's `✓ Bundled` lines and builds each entry with `Bun.build`, so a new line form or import form empties it.
- A hand-run `nsh test` in a worktree the gate has not built rebuilds the headless runner (55 s and 199
  CPU-seconds) and waits on cargo's lock beside a gate; measure a file's cost through the gate, or with
  `bun test` for Bun suites. An OpenCode start costs 1.1 CPU-seconds bare and 1.5 with the plugin, and
  nothing in its environment lowers that (six `OPENCODE_DISABLE_*` flags and Bun's transpile cache
  changed nothing), so a plugin e2e file's CPU is its boots: share one per file ([docs/testing.md](testing.md#opencode-harness)).
  An AOT build of the same version is the one thing that does lower a boot
  ([docs/testing.md](testing.md#tested-binary-cache)).
- When checking foreground launcher shutdown, close a controlling PTY as well as sending signals
  directly. Closing it sends SIGHUP; a detached workspace group needs the launcher to forward it.
- In peer-access fixtures, give tool-call arguments to the fake model, not through a user prompt.
  A target ID in a fixture's user prompt JSON grants the access the test is meant to check.
  Use a synthetic wake when testing receipt recovery so the fixture does not reset the user quota.
  For a test that exercises an archived caller, stage its prompt before archive and wake it
  synthetically.
- Native fixtures load backend source live; do not edit it or replace the tested artifact during
  a run. Measure cold startup with an isolated, admitted fixture, not the installed app. Report
  loaded JS, heap and process RSS separately; reserved buffer space is not resident memory.
- A screen fixture that uses a real tunnel needs `open(entry, { network: "live" })` and a
  disposable daemon. Otherwise NSH blocks the socket before the app can load its catalog.
- Screen fixtures must supply the normal root services their hooks use. Give each test a fresh query
  cache where used and clear it on teardown. Test empty selection and pending reads separately.
- A profile of "one older page" that scrolls with `app.scroll(list, -700)` measures the whole history:
  at the loaded start it chains page reads until the chat is exhausted (100 reads at 2000 messages: 62,407 ops,
  against 9 reads and 7,744 ops at 200; the same ~700 ops a page). Pace pages with `app.wheel` (headless
  only; 1 to 3 reads per trigger at 0 to 250 ms of read latency) on a manual clock, as
  `older-page-anchor.test.tsx` does. A page costs about 4k ops and 3k mount items at every depth reached.
- A page that lands moves the list's offset to hold the reader's place, and no scroll event reports that until the next
  frame. Anything that reads the offset right after a page (history-start pagination does) must know which progress it
  was read at (`metrics.offsetKey` in `agent-stream-view.tsx`); read as "the start", the old offset loads a page after
  every page. `older-page-chain.test.tsx` runs a host that answers at once (`SYNC_KEY` 0), which is what shows it.
- A stage between the message store and the list that walks the whole history per page costs the loaded depth on every
  landing (11 ms at 2000 messages, 1.7 at 200). Build it on `frontChange` and `madeInFront` (`core/model/prepend.ts`) and
  give it a work counter in `older-page-churn.test.ts`, which also holds every stage equal to a fresh pass over random
  chats cut anywhere. A stage that keeps something per row in a flat array or map still copies it per page (turn timing's
  map); that copy is most of what is left, about 2.4x from 200 to 2000.
- Pass no `--reporter` to a spec through `bun run t`: it reports the file failed even when every
  case passed ([caching](caching.md)).
- After adding shared hooks, check complete module mocks and transitive host-store fixtures
  ([test doubles](testing.md#test-doubles)). If inactive panels stay mounted, find controls by
  visible role and name, not test ID alone. After reload, wait for the visible toggle and read its
  expanded state before pressing it, so the test does not close a panel that restored open.
- A new-session test that needs an empty project picker must own a host with no projects: earlier
  tests can change a shared host's project catalog.
- For overlapping project edits, gate writes from two clients and inspect raw rows in the projected
  plugin list as well as the displayed name: folding can hide a leftover alias. Match the pinned
  OpenCode project-list shape; do not wrap a bare native array in a mock envelope. Hold the write
  reply, not the request, when proving that a delayed save cannot overwrite a later save.
- OpenCode caches a folder's Location per process, so a fixture that breaks a worktree's Git
  metadata must resolve that folder for the first time afterward, as the worktree-project specs do.
- Before waiting for a loader to disappear, wait for its view to mount.
- WebSocket delay fixtures must forward replies after release, including replies to requests still
  in flight when the held replies were flushed.
- In a synthetic event-gap fixture, wait until the proxy has dropped the last durable event the
  snapshot must recover before injecting the gap. A completed job and its final reply can arrive
  in different frames.
- Keep the fixture's URL hostname: substituting `127.0.0.1` for an allowed `localhost` origin can
  make a connected fixture look offline. Canonicalize private fixture paths before comparing native
  folder results: macOS `/tmp` resolves to `/private/tmp`.
- `nsh test` selectors match a view where its transforms draw it, and only on screen. For a closed drawer or a sheet that
  still slides in, `viewStyle` and `layout` are `null` and `count` is 0, so a "not shown" check passes without having looked:
  open the drawer or let the sheet rest first. Keep a fixture's readouts outside the drawer. A view under a native animation can
  leave between two queries.
- Flakes that wait on a real frame (fixed time windows, a paused clock freezing the frame that ends
  an opening, step counts that shift when rows measure late) reproduce by holding the frame's
  callbacks, not with machine load; see [determinism](testing.md#determinism-and-evidence). A
  fixed date in a test on the real clock expires (a retention fixture; the Board refresh e2e's `since`, which the
  refresh rolls to today, broke the next day); inject a clock or derive the date from now.
- Tests that count requests to a fake server: stop it with `await server.stop()`, not `stop(true)`, before the next
  test installs its own, or a read left running falls back and is counted there. Bun also resends a GET by itself when
  a pooled connection drops; answer with `connection: close` so each count is one request.
- Full app e2e under heavy load produces "OpenCode version probe timed out" flakes. Judge the load
  before suspecting a commit, and rerun solo on a quieter machine.
- Agent shells may run Homebrew's bash 5.3; CI and the release script's tests run `/bin/bash` 3.2.
  Reproduce a shell bug with `/bin/bash`: under Bun (SIGPIPE ignored), 3.2 keeps a line it could
  not write and prints it into every later `$(...)`, which has turned a recursive helper into
  endless recursion. Bun's test timeout closes a child's pipes and sends SIGTERM to that PID only;
  `bun test --parallel` gives each worker its own process group.
- Bun rejects `test.only` when `CI` is set, and child test processes inherit it; select the case with
  `-t`. Bun's `os.homedir()` ignores a runtime `HOME` change, so test home-relative policy against
  the real `homedir()`.
- Under `git bisect run`, clear `GIT_DIR`, `GIT_WORK_TREE` and `GIT_INDEX_FILE` before fixtures
  initialize repositories: an inherited `GIT_DIR` once sent fixture commands into the real repo.
- OpenCode's `message.list` returns newest first. If composer cases share a model request log,
  count only requests for the current case's prompt. Account for built-in skills such as
  `opencode` and `report` before asserting which entries are custom.
- The host Settings fixtures read OpenCode's version through `/api/info`. Daemon tests send
  the removed service requests over a test socket and expect `unsupported`.
- The app job's script tests (`sh scripts/test-scripts.sh` in `packages/app`) hold ratchets no feature test runs: the
  count of legacy radii in `scripts/radius.test.mjs` may only fall, so new code takes a role token (`control`,
  `container`, `small`, `round`). Run them before handing a branch over; a branch's own gate can pass without them.
- The test OpenCode runs `serve --stdio`, so the plugin is not the service owner there and its owner-only timers
  (the archive and peer sweeps) never run. Measure them with the role forced for the run.
- `Bun.JSONL.parse` skips a malformed or partial line where `JSON.parse` throws. Keep `JSON.parse` where a corrupt
  line must fail the test, such as a call log behind a "never called" assertion.
- Bun 1.5: `expect(p).rejects`, `.resolves` and `toThrow` on an async function return a promise. `await` each one: an
  unawaited one can settle after its test ends, and its failure lands in another test or in none. The type-aware
  `no-floating-promises` flags an unawaited `.rejects`/`.resolves`, but not `expect(asyncFn).toThrow()`, which Bun's
  types still type as `void`: look for an `expect(` line that starts without `await`. The oc-plugin's 1.4.4 types
  return `void` for all of them, so its lint (type-aware, with `@types/bun` 1.4.4) switches `await-thenable` off for
  the whole package: Bun lint's `overrides` do not reach type-aware rules, so a tests-only override has no effect. Keep
  every such `await` in the plugin's tests, and read a source `await` of a non-promise by eye.
- `await` every `app.host.send(...)` in an app test. Without it the next step can take the app first, and the event arrives only when that
  step gives up: a `waitFor` then fails after its full timeout, in about 1 of 60 reconnects on a busy Mac.
- What the platform draws or decodes needs the platform: image conversion passed on the web target and gave empty
  pictures on the Mac. `nsh test --target macos --headless <file>` runs real AppKit with no window on screen.
- A script that fills the Mac's clipboard with several files must stay alive about 1.5 s after `writeObjects`, or later
  items lose their `public.file-url` and the paste looks like a Hoorse bug.
- A user's own scroll in NSH is `onScrollDragStart` or `onWheel`; `reveal` fires neither, only `onScroll`. The
  `app.wheel` test step runs headless, on Windows and on Android, not on a Mac target.
- A `--target macos` test scrolls a cut target into view before it hovers or presses it, which looks like the app
  scrolled. A headless run does not, and a press on a covered target fails there. Text is wider headless than on
  AppKit, so a strip that overflows headless may barely overflow natively.

## Runners

Run a single affected file from its package. Never run the whole workspace suite locally unless
explicitly asked; the CI gate and other agents use the same machine. From the repository root,
`bun test` reads only the root `bunfig.toml`: the package preloads, including the server's 30 s
default timeout, do not apply, and a case that takes more than Bun's 5 s default fails with a
timeout even though it passes from its package.
The oc-plugin package has no default-timeout preload either, so every plugin e2e test that boots a service gives its own
timeout (30_000 or 60_000, the third argument): Bun's 5 s default fails it on a loaded host, and the timeout of one case
on a shared service fails the cases after it.

| Code                                           | Runner                                                                                         |
| ---------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| Server, protocol, client, CLI and root scripts | `bun test --isolate ./path/to/file.test.ts`                                                    |
| oc-plugin (`packages/oc-plugin`)               | `bun run test ./path/to/file.test.ts` there: a private home and PATH                           |
| App units (NSH, `packages/app`)                | `nsh test <file>` there; CI runs the headless sweep in `packages/app/scripts/test-headless.sh` |

From the repository root, `bun run t -- <file>...` picks the Bun runner for each Bun test file and
runs it from a CI job's environment, in a heavy slot ([test files](caching.md#test-files)). It
refuses the NSH app's files: those run under `nsh test` (see [app fixture](#app-fixture)).
On a fresh clone, run `nsh check` in `packages/app` once before `bun run knip`: knip resolves
the app's `nsh` imports through the generated `.nsh/tsconfig.json`. Without it `bun run knip`
(`scripts/knip.ts`) leaves the app out, saying so, rather than reporting every `nsh` import as an
unlisted dependency; so does a host with no NSH. The gate's install phase generates the types where
NSH is installed, before the checks job. The GitHub workflow runs no root knip.

Collocate unit tests. `*.e2e.test.ts` denotes a real service/process boundary; the filename alone
does not put it in CI. Check the [gate's jobs](#jobs) to see whether it runs there. Every CLI test and every server test not in `SERVER_UNRUN` runs in exactly one step. Keep the
`cli-units` and `daemon-e2e` CLI file lists ([ci-local.ts](../scripts/ci-local.ts)) and the server
`*.e2e.test.ts` [daemon manifest](../test-utils/opencode-ci.ts) current when adding or removing
files. `server-units` finds server unit files itself.

A CLI test leaves nothing it started running, however it ends, and stops nothing else. A failed
assertion skips the rest of a test, a timeout skips its `finally`, and `hoorse daemon start`
detaches its daemon from the CLI that started it. Start every process a CLI test needs inside
the test, with `spawnTestProcess` (`packages/cli/tests/helpers/cleanup.ts`): it runs the process
in a session and process group of its own and records that group. After each test, the CLI preload kills recorded groups and descendants. On timeout, Bun can kill
direct children first; their groups still reach what they started. The hook stops only daemons
started after the test began and no later than the PID lock's modification time (`startedAt` can
be stale after relaunch), then removes the test's directories. It checks `testDirectory` homes,
explicit daemon-command homes, and the default home under the temporary HOME set by
`runLocalHoorse`.

Homes and directories must lie in the temporary directory. Never kill by a group the test didn't
record: a test run from a shell shares its caller's group, with whatever else that shell started.
The preload also runs the cleanup on SIGINT and SIGTERM, since Ctrl-C reaches only the terminal's
foreground group, and kills recorded groups on exit. Repeated signals wait for cleanup, which has
up to 30 s. Leave home removal to the hook; deleting it first removes the daemon's PID lock.

Root typechecks read the shared packages' `dist`: build them first; see
[development.md](development.md#workspace-package-builds). Bun package preloads generate protocol
validators, not shared declarations. Root `bun run typecheck` regenerates validators too.

A test that reads TypeScript syntax uses `packages/oc-plugin/test-utils/typescript-ast.ts`: `import ts from
"typescript"` has no compiler API in TypeScript 7, and its sync API needs Node's child process handles, which Bun
lacks, so the helper wraps the async one (one native process per `parsing` call).

### Typechecking tests

The package tsconfigs exclude test files, so `tsconfig.tests.json` checks every `*.test.ts(x)`,
`*.e2e.ts(x)` and `test-utils` directory of the server, CLI, protocol and client packages, the
root script tests and the root `test-utils`. Root `bun run typecheck` and
`bun run typecheck:server` both run it. Without it, a removed export fails the test at load time
while typecheck and knip pass. The NSH app's own check (`nsh check` in `packages/app`) includes
its tests. A new test directory outside these globs needs an `include` entry.

The project uses the server's `lib` (DOM included). These follow from that and from `bun:test`'s typings:

- The global `WebSocket` is the browser's type. Use `BunWebSocket` from
  `packages/server/src/server/test-utils/bun-websocket.ts` for `terminate`, `pause`, `resume` and
  the `headers`, `protocols` and `perMessageDeflate` options.
- `expect(actual).toEqual(expected)` requires `expected` to be assignable to `actual`'s type. A JSON
  fixture or literal with wider types needs `toEqual<typeof fixture>(fixture)`.
- A stub for an injected `fetch` needs `preconnect`: `Object.assign(async () => response, {
  preconnect: () => {} })`.
- Spreading a `NodeJS.ProcessEnv` drops its index signature. Annotate the result as
  `NodeJS.ProcessEnv` before reading `env.PATH`.
- A `let` assigned only inside a callback narrows to its initial `null` and becomes `never` where
  you call it. Use `Promise.withResolvers` for a promise you settle from outside.

### Runner and tool settings measured

Measured on a 14-core Mac under utility QoS at load 4-15, Bun 1.4.4. None of these changed the gate; the
numbers keep the question closed.

| Setting                            | Measured                                                                                                                                  | Why it stays as it is                                                                                                                                         |
| ---------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `bun check` as the typechecker     | `bun run typecheck` 0.2-0.5 s warm for six projects. tsgo (TypeScript 7): 0.15-0.57 s per project. `tsc -b`: 10 s cold, 0.1 s incremental | Seeded mistakes in server, CLI and tests came out of all three with the same files, lines and codes. Nothing to gain                                          |
| `bun test --no-isolate`            | Protocol 35% faster; server units 31 s against 35 s                                                                                       | Two server tests fail at 5.0 s (push `N4`, the server that never answers) where `--isolate` passes them                                                       |
| `--parallel` above 3               | Server units: 35 s at 3 workers, 33 s at 6, 32 s at 10                                                                                    | The floor is `push/index.test.ts`: 97 serial cases of about 1 s each on real timers. Concurrent cases or fake timers move it; workers do not                  |
| `bun install --ignore-scripts`     | 3.7 s to 0.3 s for the root install                                                                                                       | The 3.4 s is cc-proxy's `prepare` (`aot.ts`, 11.8 CPU-s). A copy keyed by the lockfile would save about 3.5 s per fresh tree; not worth a second install path |
| `knip --cache`                     | 1.3 s warm                                                                                                                                | Nothing to save                                                                                                                                               |
| Cargo `debug = 0` for dependencies | App runner build 2,432 CPU-s against 2,617; target 3.2 GB against 4.5 GB                                                                  | 7%, and [the Rust cache](caching.md#the-rust-cache) leaves no cold build to shorten                                                                           |

### Shared machine

A build Mac often runs CI beside its user's daemon, OpenCode and apps and other agents' test runs.
Run heavy standalone commands with the gate's macOS utility QoS clamp (`taskpolicy -c utility`).
Do not go lower (`taskpolicy -b`, `-c background`): that class runs on the efficiency cores only and yields to
everything, so a CPU-bound Bun process took 8–34 s against 2 s at load 8–15, and the steps with a timeout (the 5 s
OpenCode version probe, 240 s per sweep file) failed for lack of CPU.
Other work on the machine can load it far past a gate's own load (stray CPU burners once ran at
load 50–97). Record the load beside a gate run before reading its failures as flakes. Compare stall times across workers before blaming an app wait. If workers
stall together, try fewer workers before raising timeouts. Reproduce timing failures without
tracing when instrumentation can mask the race.

The NSH app's packaging scripts apply the clamp through their own runners. Prefix direct native
builds with `sh scripts/run-background.sh` from the repo root:

```bash
sh scripts/run-background.sh sh packages/app/scripts/package-mobile.sh android --no-install
```

`build:shared`, `bun run t` and CI runs each take one of three machine-wide heavy slots and wait
up to 10 minutes for at least 3 GB of free memory ([heavy commands](caching.md#heavy-commands)). Run other heavy commands (Gradle, xcodebuild, a
direct `nsh` package or device test) under `lockf -k ~/.cache/hoorse-heavy.lock`, which is the
first slot.

To reproduce a CI step, give it a job's environment ([job isolation](#job-isolation)): a private
`TMPDIR` and `HOORSE_HOME`, no `NODE_ENV` and no provider credentials. Bare package test preloads
are not equivalent: the server preload changes XDG state but retains HOME and can load local env
files. Keep broad authorized runs in log files and read the exit codes and failures afterward.

## OpenCode harness

Use [test-utils/opencode.ts](../test-utils/opencode.ts), never a bare `opencode`, `opencode serve`
or `opencode --version` from PATH in a test or exploratory probe. Those can reach the user's
service, database, credentials or plugin config. A temporary `HOORSE_HOME` alone is insufficient.

`startOpenCode()` owns a private HOME, all four XDG roots, database, project, password and
loopback port. The default launch is `serve --stdio`; `managed: true` instead runs
`serve --service` with its own registration config, standing in for the TUI's shared service. It
inherits PATH/locale/TERM, not account credentials. Managed system config is a separate source: the
harness refuses it unless the caller explicitly asserts `managedConfigKnownEmpty: true`. Do not set
that flag to bypass an isolation failure.

hoorse-oc-plugin (oc-plugin) launches Claude through `cc-proxy` from PATH unless its `ccProxyPath` option is
set (the release config uses `oci`), and either installed binary can reach real accounts.
`openCodeEnvironment()` puts failing `cc-proxy` and `oci` stand-ins first on PATH and records
their arguments in `<root>/test-bin/cc-proxy.log`. A fixture that builds its own PATH keeps
`ccProxyStandIn(root)` first, and a fixture that needs Claude sets `ccProxyPath` to its fake.

Git system/global config is disabled so Apple's system credential helper cannot reach the
user's Keychain. Any Claude credential fixture must use fake file-backed credentials; a private
HOME alone does not isolate Keychain access. The pool fixture injects the cc-proxy token reader
and an ephemeral endpoint. Use the [compiled binary smoke](development.md#compiled-daemon-and-cli)
for packaging checks.

`startOpenCodePair([leftOptions, rightOptions])` starts independent services and stops a successful
sibling if the other fails to start. Always stop owned services in `finally`; managed services need explicit shutdown, and a pipe
guardian that owns each native process group keeps runner exit, termination or SIGKILL from leaving
one behind; the guarded process also carries a watchdog in its own group that ends the group once the
guardian itself is gone (its SIGKILL or a crash runs none of its handlers) and after two hours whatever
happens. Stop the service and its fake model in nested `finally` blocks, service first. Custom
service/replacement fixtures must use `spawnTestProcess` from `test-utils/opencode-process.ts`
rather than a detached spawn with ignored stdin: a plain `Bun.spawn` supervisor once outlived a
cancelled CI run and later took the installed service's port. The same goes for everything else a test
leaves running, a dev daemon (`test-utils/dev-daemon.ts`) or a browser (`trustme/web/browser.ts`): a
`finally` block never runs when the run is killed or times out, and headless shells, a dev runner and
test OpenCode services were found alive up to four days later. A fixture that loops until it is
signalled (the guard tests' detached fixtures) ends on its own too: when its directory is gone, and after
two minutes. CI reaps its owned job processes; an agent's run has no such cleanup. A shared service started
by `Service.ensure` can outlive a killed test runner even on a private port. Call
`Service.stop({ file: registrationFile })` with the fixture's registration file, never production's,
before removing the fixture root.

A fresh service's Location is cold. Plugin RPCs can fail before activation; a model, provider or
generate request can hit OpenCode's fixed 5 s wait and return `ServiceUnavailableError`, especially
on a loaded runner
([cause](opencode.md#cold-location-activation)). Call `awaitLocationActivation(service)` before
that request, not a retry or a longer test timeout. A session prompt needs no wait.

### Tested binary cache

The tested version comes from `packages/protocol/src/opencode-version.ts`, with
matching exact SDK/plugin dependencies. `test-utils/opencode-binary.ts` downloads the platform's
npm CLI artifact and checks registry integrity; cached executables have a SHA-512 receipt. The
default cache is `opencode/<version>/<platform>-<arch>/opencode` in the [shared cache](caching.md),
separate from the installed user runtime.

A build of that version that the host made itself, an AOT build, sits beside the download as
`opencode-aot` with `opencode-aot.sha256` (the hex digest). `installTestOpenCode` returns it instead of the
download when the digest matches, fails like the download does when it does not, and ignores a file with no
receipt. The file is a copy, not a link. The gate's steps (`ci-local.ts`, `ci-test-shards.ts` on the other Macs) and
every test that asks for the tested binary pick it up with no setting; a runner without the file, GitHub's
included, downloads and tests the official binary. One harness boot (private home, the plugin loaded, the fake
model, the first Location, stop) costs 1.75 CPU-seconds and 1.69 s on the official 2.6.0 binary and 1.09 CPU-seconds
and 1.44 s on the AOT 2.6.0 build: −38% CPU and −15% wall per boot (median of 8 interleaved pairs on a quiet build
host). A plugin e2e file that boots several times saves about half its CPU. The cache is keyed by version, so stage a
build once the host's tested version is the build's. The gate's job keys carry the staged build's SHA-256
(`stagedOpenCode`; every job but `format`, `scrub`, `checks` and `app`), so staging or removing it reruns those jobs
once, and a pass on one build never stands for the other. The key is the Mac running the gate's: stage the build on
every Mac that runs its shards, or the shards on one without it boot the official binary under the AOT key. Stage a
build after the machine's OpenCode tooling installs it:

```bash
d=~/.cache/hoorse/opencode/<version>/darwin-arm64
cp ~/.local/share/opencode-aot/<version>-aot.<n>/opencode $d/opencode-aot
shasum -a 256 $d/opencode-aot | cut -d' ' -f1 > $d/opencode-aot.sha256
```

Delete the two files to test the official binary again, or point `HOORSE_TEST_OPENCODE_BIN` at it (below).

```bash
bun test-utils/opencode-binary.ts
bun check -i -p tsconfig.harness.json
bun test --isolate ./test-utils/opencode.test.ts
```

| Variable                       | Meaning                                                    |
| ------------------------------ | ---------------------------------------------------------- |
| `HOORSE_TEST_OPENCODE_BIN`     | Explicit test executable; startup still probes its version |
| `HOORSE_TEST_OPENCODE_VERSION` | Expected concrete version; never the string `latest`       |
| `HOORSE_TEST_OPENCODE_CACHE`   | Persistent cache root override                             |

Do not change the tested version to work around a failing test.

### Fake model

`startFakeModel()` from [test-utils/opencode-model.ts](../test-utils/opencode-model.ts) serves
scripted responses over HTTP. Use its response gate to hold a turn for a race. Only primary turns
use your scripts: reserved title, summary and compaction requests get fixed responses and do not
consume primary turns.

Each model name has one cursor for the life of the fake, so when cases share a fake, the default
`scripted` model's turns run out for whichever case comes last. A case that needs a reply gives
itself a named script and creates its session on that model.

Delegation fixtures must budget the parent's native input/completion reactions as well as the
launch turn. Assert those requests separately from the child's work and wait for the resulting
parent idle before taking notification or unread baselines. Keep counted scripts finite; `repeatLast`
would hide duplicate reports. The [report contract](agent-lifecycle.md#delegation) owns which events wake a parent.

A server suite that only needs the same reply from every prompt uses `isolatedOpenCode()`, whose
model sets `repeatLast`: the last turn answers every later request, so no case counts the prompts
another one sent. With a counted script, the case that sends the first prompt past the end fails
with `Fake model script exhausted`, in whichever file it lands.

Pass `model.config` to `startOpenCode`, create the session in `service.directory`, and wait for
session completion before checking final events and recorded requests. This exercises the real
OpenCode API and event path, not a real integration's authentication or model behavior.

## App fixture

The app's tests are the NSH app's own (`packages/app`), run by `nsh test` on headless engines:
unit tests build their data with `createFixtureCore()` from `src/core` and never touch live user
data or the real daemon. The network is stubbed; `network: "live"` smoke tests stay out of the
headless sweep. Use a private fixture for an empty catalog; in recovery tests, wait for known
retained session rows to load before asserting.

Run device and screenshot tests separately through `packages/app/scripts/device-test.sh` on the
headless iPad simulator or Android emulator. `--target web` screenshots open a browser. Screenshots
land in `packages/app/artifacts/` (git-ignored). Commands, hard rules and mirrors for package builds are in
`packages/app/AGENTS.md`; manual checks against the installed daemon are read-only.

### Opt-in measurements

A timing measurement measures the machine as much as the change, so it skips unless you set its
variable; CI sets none. The app's perf tests live with their suites (for example the vendored
protocol's `perf/validation.test.ts`, run under `nsh test`); run them by hand on an idle machine
from a normal-priority terminal (`HOORSE_NORMAL_PRIORITY=1` skips the utility QoS clamp; it cannot
remove a clamp inherited from a parent process). They compare builds; they are no gate. Keep a
case's count-based checks in CI.

### Resume checks

Resume behavior is covered by the client connection tests
(`packages/client/src/connection.test.ts`: wake reasons and received close-code semantics) and by
the NSH app's own tests under `packages/app/src/`. These checks do not emulate Android
launch-response delivery, an OS wake or installed Tailscale.

## CI

Two gates test a commit.

**GitHub CI** ([`.github/workflows/ci.yml`](../.github/workflows/ci.yml)) runs on GitHub-hosted
runners only, never self-hosted, with `contents: read`; every action is pinned by its full commit
SHA. The scrub guard (gitleaks plus `.githooks/scrub-patterns.txt`) runs first and gates the rest.
The oc-plugin and app jobs build against the private cc-proxy git dependency: oc-plugin pins it,
`packages/protocol` is in the app's graph and imports oc-plugin subpaths, and root `bun install`
hard-fails without it. They clone it through a read-only deploy-key secret
(`CC_PROXY_DEPLOY_KEY`) over an SSH host alias
(`scripts/ci-private-deps.sh`); `deps-access` probes with the key when it exists and anonymously
otherwise, so forks and outside PRs skip those jobs with a notice and the run succeeds. On a pull
request, `plan` (`scripts/ci-plan.ts`) leaves out the jobs the diff cannot reach: the gate's own
inputs for them (`JOBS`: the app reads protocol, client, the oc-plugin files the protocol imports and the app; the plugin reads oc-plugin),
the files their code imports outside those paths, root files, the workflow and the files it runs by path. A
server-only or docs-only pull request runs only the scrub guard. Any other event (a push to main,
`beta/**`, `release/**` or `wp/**`, a manual run) and any failure to plan runs everything, which is what
catches what the graph misses. A skipped matrix job reports under its unexpanded name, so branch protection
requires `CI result` (it fails on a failed or cancelled job and passes the skipped ones) and `Scrub guard`, not
the shards.

**Every job a push or pull request runs is on Linux, and all of them run at the same time.** GitHub gives a repository up
to 20 Linux runners within seconds. It gives macOS runners when it has some: run 52540574446 asked for eight, waited up to
15 minutes for each, and five were cancelled without ever getting one. The local gate runs the same tests on macOS, and a
release is gated there. The jobs:

| Job                | What it runs                                                                                                                                                 |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| oc-plugin tests    | Six shards of `bun run test` (its private home), balanced by `packages/oc-plugin/ci-timings/plugin.json`; typecheck and lint in shard 1                      |
| App check + build  | `nsh check`, `cargo check` of the crates' macOS and iOS code (Rust alone, so Linux compiles it), a release bundle, the script tests                          |
| App test runner    | Builds the headless runner the sweep shares, when no cache holds it                                                                                          |
| App headless sweep | Eight shards, balanced by `test-headless-times.json`, after the runner; they leave out `native/harness/`                                                     |
| App native harness | The four `native/harness` files: an NSH app of its own, with a runner of its own                                                                             |
| Android device     | The emulator tests; experimental, so `CI result` does not wait for them                                                                                      |
| iOS simulator      | Only by hand (Run workflow): it needs an iOS 27 SDK, which GitHub's macOS images do not have yet. Also runs the `*.screens.test.*` set, on "Hoorse NSH iPad" |

Refresh `plugin.json` from `~/.local/state/hoorse-ci/timings/plugin-*.json` (per-file milliseconds from the gate's
`--timings` tables) and `test-headless-times.json` with `test-headless.mjs --record-times <log>`, from the eight shards'
logs in one file, when files move. Packaging and signing never run on GitHub.

The headless runs on Linux link the same crates as the Mac's (`linux` in their `targets`, `nsh.json`), with the same fakes.
Without that NSH puts placeholders in their place, and the tests pass without the app's encryption, secure store and local
daemon. The fakes answer as the Mac's build there (`builtFor`).

GitHub caches, all keyed by OS and architecture and never holding secrets (deploy keys live in
`~/.ssh`, outside every cached path): `.github/actions/setup-bun` passes `scripts/bun-version.txt` to
`setup-bun` as `bun-version` (its own `bun-version-file` knows only `package.json`, `.tool-versions`,
`.bumrc` and `.bun-version` by file name, and installs the latest stable Bun for any other, which is
not the pin once a newer release exists) and fails when the installed Bun is not the one named. The Bun install cache
(`~/.cache/hoorse/bun-install-cache`, where `bunfig.toml` puts it) is keyed by that version (`setup-bun`'s
`install-cache` input; the plugin job keeps its own cache step, which also holds the tested OpenCode); the
NSH release tarball is keyed by `nsh-install`, which pins its SHA-256. The other blocks the jobs
share are local actions beside `setup-bun`: `app-setup` (all an app job needs), `rust-toolchain`, `cargo-state` (the Cargo
entries below) and `install-dependencies`, which takes the deploy key as an input because a composite action cannot read secrets.
A repository has 10 GB of cache and GitHub evicts the oldest entry, so cache only what takes longer to make than to
restore: the Android SDK and emulator images (4.5 GB) install in under two minutes and are not cached.

The **Cargo state** is one entry per kind of build (`app`, `check`, `harness`, `android`): the Cargo registry and git checkouts, NSH's
home, the workspaces NSH generates and the target dir, all from one job. An entry that mixes parts saved by different jobs
at different times is cold: cargo recompiles whatever is older than its sources. The key hashes the crates' sources and
`nsh.json` without its version and build number, and falls back to the newest entry of the same Rust and NSH.
Only the job that built something saves it. A sweep shard with an exact hit sets the crates' files to an old date, because a
checkout is newer than what was built from it and cargo would build them again in every shard.

A new NSH, Rust or crate makes the first run of a branch build the runner: 8 minutes, once, instead of 12-20 in every
shard. GitHub's builds compile the dependencies at `opt-level = 1` (`cargo-state`), where NSH asks for 3: that build is a
third shorter and the tests are as fast. NSH builds the runner only for a file whose app imports the crates, so the job that
prepares it must name such a file; one that does not builds nothing, and every shard builds its own. A branch reads its
own entries and `main`'s, no other branch's.

**The local gate** ([scripts/ci-local.ts](../scripts/ci-local.ts)) runs every job, including the
root workspace jobs (format, typecheck, lint, knip, scripts, the protocol/client/server/CLI units,
the harness and daemon end-to-end tests). Those stay local: fast TypeScript beside the Rust/NSH
builds on GitHub, and the harness/daemon jobs exercise oc-plugin at runtime. It tests
one exact commit and requires a pass for every gate job, including any reused passes. Nothing
schedules a run. Run builds and tests on other Macs through the build-runner script
([quick start](../CLAUDE.md#quick-start)).

```bash
bun scripts/ci-local.ts [<commit-ish>]           # the default gate, on HEAD by default (= --quick)
bun scripts/ci-local.ts --quick <commit-ish>     # same: affected jobs, cached test results reused
bun scripts/ci-local.ts --full <commit-ish>      # every job: release candidates
bun scripts/ci-local.ts --no-cache <commit-ish>  # ignore job passes and the test-result cache: run everything
bun scripts/ci-local.ts --github <commit-ish>    # leave the jobs GitHub's CI passed on that commit to it
bun scripts/ci-local.ts --only app,checks        # some jobs
bun scripts/ci-local.ts --force <commit-ish>     # run jobs that already passed on these inputs
bun scripts/ci-local.ts --keep <commit-ish>      # keep the run's worktree for debugging
bun scripts/ci-local.ts --jobs                   # the jobs
bun scripts/ci-local.ts --env <dir>              # a job's environment, for running a suite by hand
```

Run it from any checkout that has the commit. It tests the commit, not your working tree, and runs
the commit's own copy of the script, so a result reflects that commit's gate. One run holds
`~/.cache/hoorse-ci/gate.lock` (through `lockf`) at a time; a second run waits for it. The lock
outlives every step of the run, also when the launcher or the run's orchestrator is killed
([job isolation](#job-isolation)). Under the lock, the run also takes one
[heavy slot](caching.md#heavy-commands).

### Running the gate by hand

- Run `ci-local.ts` with the NSH build `packages/app/nsh.lock` pins on `PATH` and `NSH_HOME` set: source that
  side-by-side build's `env.sh` first. From a shell with only the global CLI, its install job fails at `nsh check`
  ("nsh.json asks for nsh-extra 0.10.1, but … this app builds with nsh 0.10.0") before any test runs.
- Run `bun scripts/ci-local.ts` bare: it takes the gate and a heavy slot itself. Under `lockf` on a
  heavy slot it exits 75 without testing while another run holds the gate
  ([caching](caching.md)). To wait for a quiet machine, loop on the load average instead.
  `--only` exits 1 with `result: incomplete` even when the selected jobs pass, so read the job lines.
- `rb.sh` holds a run back on a host with under 6 GiB of free memory while another run is on it ("skipping it"), so a
  short job can queue for half an hour on a busy night. `RB_MEMMIN=0` lifts the floor; it protects the other lanes' runs,
  so ask first.

### GitHub results

`--github` asks GitHub for the commit's check runs (`gh api`, the `origin` repository) and leaves a gate job to GitHub
when every run of the GitHub job that runs its tests is on the commit, finished and green
([scripts/ci-github.ts](../scripts/ci-github.ts)): the plugin job's shards for `plugin-units` and `plugin-e2e`, the app
check, the native harness and every sweep shard for `app`. GitHub's passes are Linux ones: leave `--github` out for a
release, so that its tests also run on macOS. The summary lists them as reused, with the run's URL, and they count toward
the verdict whatever `--force` and `--no-cache` say. A missing shard, a skipped job (the plan left it out of a pull
request), a run still going, a red run, a commit GitHub has not seen and a failed `gh` call cover nothing: the gate runs
those jobs itself. The plugin jobs are 44% of a cold gate's CPU-seconds (992 of 2,271) and the app 32% (731), so push the
branch, let the plugin job finish, then gate it with `--github`.

### Reuse

Each job lists the packages it reads in the script's `JOBS` table (`scripts/ci-local.ts`). A job's
key hashes the resolved tools (the Bun version included), its definition (paths, commands and the job environment), every
tracked file under its paths, and every file its code reaches outside them: relative paths in
string literals (imports, `new URL(…, import.meta.url)`, `resolve(dir, "../…")`), followed
transitively through tracked files (`scripts/ci-reach.ts`, which resolves each reference with
Bun), plus `bunfig.toml` preloads.
An extensionless reference reaches every file it can resolve to.
Type-only imports are skipped, since no runtime loads them, and so are packages imported by name:
list those among the job's paths. That is how a job reads the parts of `scripts/` and `test-utils/`
it uses, and nothing else of them: a comment in a script no job reaches reruns only `format`,
`checks` and `scripts` (and `scrub`, which always runs). A pass is recorded under `~/.local/state/hoorse-ci/inputs/<key>/`, and every
later run with the same key reuses it instead of running the job; a failure on the key removes it.
So a rerun of a commit runs only what failed, a commit that changed only the server runs only the
jobs that read the server, and a documentation commit after a green one runs only `format` (Bun's
formatter checks Markdown). `--force` ignores the recorded passes and failures.

A failed job records what it has left under the same key, and the next run on those inputs repeats
only that: a step that passed does not run again. A Bun suite runs again on the files its JUnit
report shows failing, when the report has a suite for every file the run counted
(`Ran N tests across M files`): a crashed worker's file has none, and then the whole step runs.
A step that names no file, or that was stopped, runs in full.

A job also keeps a source key, the same key without its own test files. When a job has no pass on
its inputs but passed on a commit with the same source key, only test files changed since, so only
they run: Bun suites with `--changed=<that commit>`. A step that takes no test files runs whole
when a changed test sits under its directory and is left out otherwise. A changed test that
another input file names (by path, or as an import) runs the whole job, since that file reads it
too. The app job's steps take no paths, so an app test change reruns them whole at job level; the
headless sweep then skips each test file whose content key matches a cached green.

A source change never narrows a Bun suite below its job. The key follows imports, and a test that
starts the daemon, OpenCode or the CLI runs that package's whole source in the process it spawns:
49 of the server's 90 test files, 15 of the CLI's 25 and 132 of the plugin's 198 reach such a
spawner, and every daemon and plugin e2e file does, so `--changed` would skip tests that a change can
still break. The jobs a change leaves out and the app's per-file cache are the narrowing that is sound;
a one-line server change runs the daemon e2e files whole, 1-1.5 minutes.

The app sweep's result cache (`scripts/test-cache.ts`, `~/.cache/hoorse/test-results/`) is keyed
per test file and target by the test's Bun.build import closure, the NSH-observed bundle sources
of the entries it opens (`.nsh/test/build/<pid>-*/N.js.map`), global inputs (`nsh.json`,
`nsh.lock`, `theme.json`, the protocol AOT digest, Rust sources under `native/` and `ext/`, the
harness and fixtures) and the exact toolchain: NSH version string and binary hash, the CI Bun and
Node, host platform/arch, and target/device class. Unknown dynamic constructs, unresolved imports
or a missing observation make a file uncacheable: it always runs. Only green runs are stored; the
summary lists every cached file with the SHA where it went green. A red on an identical key deletes
that key's green and appends to `~/.cache/hoorse/test-results/flakes.log`. Entries are shared
across hosts by rsync (best effort; the local cache still works offline).
`HOORSE_TEST_RESULTS_SHARED` is `off`, or a directory or `host:path` to sync with; unset, it uses
`hoorse-test-results` on the shared volume `HOORSE_DEVCACHE` names when that is mounted, else the
remote in `HOORSE_TEST_RESULTS_REMOTE`, else nothing is shared. `--no-cache` (or `HOORSE_SWEEP_NO_CACHE=1` for a standalone sweep)
forces every test to run; `--force` still reuses cached test results unless `--no-cache` is given.
A release `--full` may accept cache hits because the key covers the exact NSH build and device
class; use `--no-cache` when a run with no cached greens is required.

### The sweep's schedule

`packages/app/scripts/test-headless.mjs` starts files longest first (the times table, the median
for a file it does not know), so the tail is made of short files, and starts another only while the
machine's CPU is under `HOORSE_SWEEP_CPU` (default 0.8) busy, with at least two files in flight
and at most `HOORSE_SWEEP_JOBS` (default: the cores less two, at least four; `scripts/test-headless-schedule.mjs`).
A sweep file mostly waits: four at a time kept a 14-core Mac at 1.1 cores, where a quiet
12-core host ran the 353 files in 245 s at the governed width and in 450 s at four wide. Because the width
follows the CPU, the sweep slows down beside the gate's other jobs instead of starving their
timeouts. A cold target builds the runner once for the app and once for `native/harness` (its own NSH app
with its own Rust workspace); the files that start first wait for it behind cargo's and NSH's locks, with a
30-minute limit in place of the watchdog, and nothing runs alone first: a warm target builds the runner in
seconds, and the lone warm-up file this replaced saved the batch nothing (18 files, warm: 24-25 s without it,
25-27 s with it; cold, no mbx: all 18 passed behind a 5 m 33 s build). The files in `SERIAL` (full apps whose 30 s case limit a loaded batch can pass)
run one at a time beside the batch.

The describe lock (`.nsh/rust/.describe.lock`) serializes only the cargo freshness check at the
start of each `nsh test`: a file with a warm target costs about 0.2 s of process time, so the
schedule, not the per-file overhead, sets the sweep's wall time. The headless
runner is the one cold cost, once for the app and once for `native/harness`. With a warm shared
target (`CARGO_TARGET_DIR`, per NSH commit and manifest hash) its build takes 3 s. A cold target
takes 2-6 minutes when the crates compile (150 s for the app, 75 s for the harness, measured on a
quiet host). The app and `native/harness` are two NSH apps with two Rust workspaces; built into one
target, the harness replaces the registry crates the app's runner links, so the app's next build
compiles about 35 crates again (219 s on a 14-core Mac, 6 s when each workspace has a target of its
own), which is why most gate runs paid a rebuild. The sweep gives `native/harness` files the
`harness` subdirectory of `CARGO_TARGET_DIR`. A harness build also compiles again from scratch in a
checkout at another path (147 s, against 4-9 s at the same path); that cost stays, once per gate tree, and
only when a harness file runs. A job's environment
is built from nothing, so it passes `RUSTC_WRAPPER`, `SCCACHE_DIR` and `SCCACHE_CACHE_SIZE` on
from the host (`jobEnv`). That sccache then answers the builds is not shown: after a full gate
with them set, `sccache --show-stats` read zero requests (NSH starts cargo itself); check a
build with `nsh test -v` and the process list before relying on it.

The Trustme builds (the release-bundle check, the harness job's Trustme web test) leave
`packages/app/nsh.json` alone: they run in a copy of the app folder whose `nsh.json` is Trustme's manifest
(`trustme/web/trustme-app.mjs`). Every `nsh test` reads that file when it starts, and a build that swapped it in
place gave a file that started meanwhile Trustme's palette (`#eceae6` text, not Darker's `#f4f4f4`: two Gallery colour
reads) and the script checks Trustme's name and id; a lock kept them apart, and made the sweep and the checks take
turns. The copy holds the app folder's files by copy-on-write (milliseconds) and links `node_modules` and `target`; it
sits in a temporary `packages/` of links to the real siblings, because the app imports `../../../../client/src`. It
builds the same `bundle.js`, bytecode and `app.json` as the swap did. `package-macos.sh --beta` and `--trustme`
still swap in place (restored on exit): do not run a hand-run `nsh test` beside one in a checkout.

The headless sweep is sharded across hosts when the gate runs on one of them and the build-runner
script `rb.sh` is installed (`RB_SH` is its path, with no default): `scripts/ci-sweep-shards.ts` runs one
shard per host — its own directly in the gate tree, the others through `rb.sh` from a twin worktree
(`trees/<sha>/gate-sweep`, a checkout of the same commit; see below) — with
`HOORSE_SWEEP_SHARD=i/n`, balanced by the measured per-file seconds in
`packages/app/scripts/test-headless-times.json` (regenerate it from a sweep log with
`bun packages/app/scripts/test-headless.mjs --record-times <log>`). `HOORSE_SWEEP_FILES=<path>`
restricts a sweep to the newline-separated files in `<path>`. `HOORSE_SWEEP_HOSTS` sets the
comma-separated host names (short names; unset, there are none and one local sweep runs). A host gets
shards only if rb.sh would give it a slot when the sweep starts (`RB_PLAN=2`, as for plugin e2e below: asleep or away
after five seconds, under 6 GiB of free memory with another run on it, load over rb.sh's limit and full slots all say no), and
the others take its files. A shard whose rb.sh fails before the sweep runs, as with an rsync race against the local shard (exit 23),
starts once more and then runs here; if the host no longer has a slot by then (it went to sleep mid-gate), there is no
second start (rb.sh would wait for the Mac), the shard runs here and the host is dealt no more. Remote shards run under
`rb.sh --timeout 600`, so a stuck Mac costs ten minutes, not rb.sh's hour. The sweep splits into three shards per host and deals them as hosts free up:
the Macs are not equally busy (this one also runs the gate's other jobs; the other automatic hosts take other
agents' builds), and with two equal shards the same weight took 92 s on one and 228 s on the other, or the
reverse when the other host was the busy one. `HOORSE_SWEEP_SHARDS` sets the count, `HOORSE_SWEEP_CAPS=host=n` caps the shards a host takes while another host can (the Mac that hosts the Claude pool: its CPU is not the gate's to use up; a capped host takes more only when no other host is left), and `HOORSE_CI_LOCAL_SWEEP=1` forces one local sweep and one local plugin e2e (also the
fallback on a host without `rb.sh`, or one not in `HOORSE_SWEEP_HOSTS`). `RB_SH`, `HOORSE_SWEEP_HOSTS`,
`HOORSE_DEVCACHE` and `HOORSE_TEST_RESULTS_REMOTE` belong to the machine, not the repo: set them in
`~/.config/hoorse/devices.env` ([host and device settings](development.md#host-and-device-settings)). A Mac that must
run no tests, builds or benchmarks is left out of both lists that send work: it is not in `HOORSE_SWEEP_HOSTS`
and rb.sh has no slots there and refuses it by name (`--host`, `RB_HOST`), so the sweep, the plugin e2e
shards and a helper's builds stay off it. Nothing in the repo names a host: the gate itself runs wherever you start
it, so don't start it on such a Mac. rb.sh also skips a host with under `RB_MEMMIN` GiB (6) of free
memory, counted as `scripts/heavy-slots.ts` counts it, while another run is on that host, so runs queue up on a
memory-tight host instead of piling onto it (a full gate once ran beside two emulators and other runs on a 16 GB
host, and jetsam killed about 25 system daemons); `RB_MEMMIN=0` turns the floor off. Each shard log is kept as
`sweep-shard-<i>-<host>.log` beside the job log; the summary merges their `N run, M cached`
counts and cached files.

Remote shards mirror a twin worktree, not the gate tree: the gate tree is written to while the jobs run (the app's
`.nsh/types`, build outputs), and an rsync of it races them (exit 23); every shard mirrors again, so the more shards, the
likelier the race. The shard that runs here reads the gate tree.

The app job's `nsh check` is cached by a
stage key like the test key — global inputs, every file of the app and protocol trees, the exact
NSH build and toolchain — under `~/.cache/hoorse/stage-results/`. A cached green is skipped with
`cached (green at …)` in the log; a red deletes the green for that key (strict), and
`--no-cache` bypasses the cache while still recording a green or removing a red key. A cached green writes
no files, and knip needs `packages/app/.nsh/tsconfig.json` and `.nsh/types` in the fresh tree, so install
restores a copy of them (`stage-results/nsh-types/<key>`, keyed like the check)
and runs `nsh check` only when there is none: 10 s on every gate whose app and protocol trees changed,
milliseconds on every other.

For CI reuse, documentation means `docs/`, root `*.md`, any `README.md`, `AGENTS.md` or
`CLAUDE.md` and `LICENSE`. A Markdown fixture under a package's `src` is a test
input. Root files and the
protocol, client and oc-plugin packages are every package job's inputs. The app job reads the protocol, the client and
the app, and of oc-plugin only the files the protocol imports by package name (`PLUGIN_FOR_APP` in
`ci-local.ts`): an oc-plugin change elsewhere leaves its key, and GitHub's app jobs, alone (13% of the last 300
commits touched only such files). `ci-plan.test.ts` fails when the protocol imports an oc-plugin export
that list does not read; the reach graph follows relative imports, never package names. Keep a job's paths complete when it starts
reading another package by name, or a file by a computed path: a job that reads a file outside its
paths and its reach can be reused after that file breaks it.

### Plugin e2e on several hosts

`plugin-e2e` is CPU-bound: 355 tests in 72 files, six workers keeping about five cores busy for
2 m 20 s on one host, while the sweep's other host sat at 20 % CPU. Its first pass is shared with the
Macs in `HOORSE_SWEEP_HOSTS`: `scripts/ci-test-shards.ts` runs shard 1 here and the others through
`rb.sh`, one per host that rb.sh would give a slot to at that moment (`RB_PLAN=2`: a train, full slots, a
load over rb.sh's limit, a laptop on battery or a Mac that does not answer ssh leaves its files here; the sweep uses the same
check, `freeHosts` in `scripts/ci-sweep-shards.ts`).
The files are split into one list per host, balanced by `packages/oc-plugin/ci-timings/plugin.json` (a file
the table lacks counts as the median): the heaviest file first, into the lightest list. A sharded run reads
the table for the order of its files and does not write it. The lists are fixed, not dealt as hosts free up like
the sweep's: a start on another Mac costs about ten seconds, which a job of two minutes cannot spend twice.

- The other host runs the shard from a twin worktree, `trees/<sha>/gate-plugin`. rb.sh mirrors a
  worktree under its own name and counts a host busy by it: from `gate` the shard would wait for the
  sweep's own shard on the same host.
- The step runs under oc-plugin's private home, where ssh finds no keys and `devices.env` is not
  read. The script takes the real home (`userInfo().homedir`) for ssh and rb.sh; the shard that runs here
  keeps the private one. The other host builds its own private home and tested OpenCode (`--here`), and
  declines (exit 255, so the files run here) when its Bun is not the gate's.
- One JUnit report and one "Ran N tests across M files." line come back, so `bunSuite` retries failed
  files as for a local run. The retry runs here, whole and alone. A narrowed run (`--changed`: the
  mirror has no git history) and a retry list are not sharded.
- A shard that never started (rsync 23/24, ssh 255, rb.sh's 124) starts once more, then runs here
  (`runShard`, as the sweep's); a shard that ran and failed is reported as it is.
- A host's first shard sets up its `gate-plugin` mirror (install and shared build); it stays warm.

### Reading a result

A run writes to `~/.local/state/hoorse-ci/<full-sha>/`:

- `result`: the default gate's `pass` or `fail`; a `--full` pass writes it too. `result-full` is
  `--full`'s `pass` or `fail`.
- `summary.txt`: the latest run's job results, wall time, CPU-seconds and notes. The CPU column is this
  Mac's; the shards other Macs ran report theirs (`/usr/bin/time -p`) into the job log (`on other Macs:`) and
  the summary's last line, `cpu-seconds: this Mac N · <host> N · total N`. CPU-seconds grow with load: the same
  work took 1,168 on a quiet run and 1,810 beside other work, so compare gates run under the same load.
- `<run-id>/summary.txt` (this run's summary, including its run ID), `<run-id>/inputs.json` (the run
  ID, target SHA and companion plugin path and commit, or null for the pinned plugin),
  `<run-id>/<job>.log` (a job's output, ending with its CPU-seconds and cores) and
  `<run-id>/<job>-artifacts/` (a failed job's kept artifacts, when the job defines any).

A run writes `result` once every gate job has passed or one has failed; an `--only` run that leaves
a job without a pass, and an interrupted run, keep the earlier verdict. The launcher reserves the run directory using an ID made from the start timestamp, launcher PID
and a random suffix. The same ID appears in the summary and inputs even when the target runs an
older script. Use the current launcher for release evidence; a companion-plugin pass does not
validate the pinned dependency.
Green CI on a commit means its `result` reads `pass`; a pass on a later commit does not cover an
earlier one. A `reused` row names the commit whose run passed. Logs go after 30 days; `result`,
`result-full`, `summary.txt` and `commit` stay. Bun steps using `--only-failures` omit individual
passing cases from their output.

A failed file runs once more, alone, before the gate calls it red: a Bun step reruns its failed files
(one worker, nothing narrowed) when its report names them, and the app sweep reruns its failed
files one at a time once everything else has finished (the first twelve; more failures than that
are a broken change). A file that passes only on the rerun counts as a pass. The summary lists it
under `flaky (passed on retry)` with its first error, and every flake is appended to
`~/.local/state/hoorse-ci/flakes.log` (one JSON line: time, commit, job, step, file, error). A flake
still needs a root-cause fix: read the log across runs before choosing which. A file that fails
twice is red.

To classify a red job, run the gate on the commit again: it repeats only the failed units. A unit
that fails the same way again is a regression. One that passes is a flake: its pass names the failed
run, a later `reused` row says `passed after a failure`, and it still needs a root-cause fix.

### Jobs

`bun scripts/ci-local.ts --jobs` lists them; `JOBS` in `scripts/ci-local.ts` defines them.

- `install` runs once for all jobs: dependencies (root and the app's), the shared build, the tested
  OpenCode and the NSH symlink. `format` (`bun fmt --check`) and `scrub` run before it; every other job
  starts once it passes. `scrub` is the pre-push guard (`.githooks/scrub-guard.sh`) over the commits this one adds to
  what the remotes hold, with the private patterns file (`HOORSE_SCRUB_PRIVATE`, default
  `~/.config/hoorse/scrub-private.txt`), so a leak fails the gate and not the push. It reads history and that
  file, so no earlier pass counts (`reuse: false` in `JOBS`), and it skips, saying so, where the file is absent: GitHub's
  scrub-guard job runs the public patterns.
- `checks` is typecheck, lint and knip; `scripts` is the root script tests; `shared-units` is the
  protocol and client Bun suites.
- `cli-units` runs CLI files that start no daemon or OpenCode service; `daemon-e2e` runs the
  [daemon manifest](../test-utils/opencode-ci.ts) beside the CLI daemon tests and the binary smoke. A
  file of the manifest that waits on a service or a clock stays short: split it by case (the bridge's
  cold-plugin cases have files of their own) or give its daemon the short timeout the case needs
  (`httpIdleTimeoutSeconds`, a moved `Date.now`) rather than waiting out the production value.
- `server-units` runs server unit files, without the files `SERVER_UNRUN` names.
- `harness` runs the OpenCode harness type check and tests that start real services.
- `plugin-units` and `plugin-e2e` run oc-plugin's tests (`packages/oc-plugin`), split by whether a
  file starts OpenCode services (`*.e2e.test.ts` and `PLUGIN_SERVICE`), each under the plugin's
  private home and PATH (`packages/oc-plugin/test-utils/private-home.ts`); `checks` also runs its
  typecheck and lint; `plugin-e2e` shares its files with the other hosts ([plugin e2e on several
  hosts](#plugin-e2e-on-several-hosts)). Every plugin test file runs in exactly one step (ci-local.test.ts). A change
  to oc-plugin reruns every package job but the app, which reruns only for the files the protocol imports.
- `app` runs the NSH app: its own install, `nsh check`, the release-bundle check
  (`packages/app/scripts/check-release-bundle.mjs`) and the headless sweep
  (`packages/app/scripts/test-headless.sh`: every `*.test.ts(x)` in the app — `src/`, `ext/`,
  `dev/`, `native/harness/` and `App.test.tsx` — each test file in its own process, device and
  screens tests left out; unchanged files are skipped by the result cache; [how the sweep
  schedules](#the-sweeps-schedule)) and the app's script checks
  (`packages/app/scripts/test-scripts.sh`: `node --test scripts/*.test.mjs` and
  `package-local-test.sh`). The sweep is one lane of the job and the check and script checks
  another; the release build rewrites the app's `.nsh/types`, which the sweep and the check read, so it
  runs alone after the lanes.

A job runs its later steps after a failed one, so one run shows every red step. A job's `lanes`
(`JOBS`) run side by side, each lane in order: name them only where the steps read nothing of one
another (`checks`: knip beside the rest; `shared-units`: protocol beside client; `daemon-e2e`: the daemon
files beside the CLI daemon tests and the smoke). A Bun suite in
a lane writes its output to a file of its own that joins the job's log when it ends, so its
failed files still run again alone: the rerun waits until the job's other lanes have ended, so it does not meet
the load that failed it. A new workspace
package needs a job, or a step and its path in an existing job, in `JOBS`. A server test file that
runs in no step goes in `SERVER_UNRUN` with its reason; none does today. Hoorse's daemon and app
jobs load oc-plugin from the same tree.

### Job isolation

A run checks the commit out once, under `~/.cache/hoorse-ci/trees/<sha>/gate`; its `install` job
installs the root and app dependencies, builds the shared packages and installs the tested OpenCode
there for every other job.

Each job gets a private `/tmp/hoorse-ci.*` temp directory and Hoorse home. Its environment is built
from nothing: HOME, USER, `LANG=en_US.UTF-8`, `CI=true`, a PATH of CI's Bun, Node and NSH
symlink plus `~/.cargo/bin` and the system directories, the cache directories and the tested
OpenCode. Agent shells carry `NODE_ENV=production`, provider keys, `OPENCODE_*` and the installed
`HOORSE_HOME`; none of it reaches a job. Setup fails when `claude` resolves on the job's PATH. The
private plugin dependency installs over HTTPS through the existing credential helper. The script
reads the Bun version from `scripts/bun-version.txt` (a stable release) and pins Node in `scripts/ci-local.ts`. It
checks each downloaded zip against the SHA-256 pinned there (Bun's from the release's `SHASUMS256.txt`) and caches
the Bun under `~/.cache/hoorse/tools/bun-<version>`. The job keys include the Bun version, and the formatter
ships inside Bun, so a Bun bump can fail `format:check` on an unchanged tree: the bump commit runs
`bun run format` ([bumping Bun](development.md#bumping-bun)). The NSH binary is symlinked from this
machine's `~/.nsh/bin/nsh` when one exists. With `rb.sh` on the side-by-side NSH, the gate uses the
launcher-selected `nsh` and `NSH_HOME`. `nsh check` also needs cargo, hence `~/.cargo/bin` on
the job PATH; the app job fails without an NSH install.

Every step runs in its own process group under a guardian,
[ci-local-guard.ts](../scripts/ci-local-guard.ts). The guardian stops the group (TERM, then KILL
after ten seconds) when the step ends, when its job passes its time limit (ten minutes; sixty for
the app job), when the run is interrupted, and when the pipe from the orchestrator closes, so an
orchestrator killed by SIGKILL takes its steps with it. The launcher starts the run through
`lockf`, whose command, the holder, guards the orchestrator the same way: a killed launcher stops
the run. The holder releases the lock only once every step guardian has closed.

A guardian's exit does not prove its processes gone, so each run has a record in
`~/.cache/hoorse-ci/runs/<id>/`, written under the lock before the run starts anything. Every
guardian, step command and process a fixture launcher detaches (`spawnTestProcess`, the CLI test
daemons) registers its PID and start time there before it runs, through `ciCommand()` in
[ci-registry.ts](../packages/oc-plugin/test-utils/ci-registry.ts). While jobs run, the orchestrator also registers every
group leader it finds under a job's registered processes, every two seconds (`adoptGroups()`):
`bun test --parallel` runs each worker as the leader of a group of its own, which the step's
guardian does not stop. A release-script fixture in such a group outlived its worker when a job
timed out; launchd adopted it, nothing linked it to the job any more, and it forked for hours. When
a job ends, and again before the lock is released, `reap()` stops what the record names, the rest of
the groups those processes lead (also once their leader is gone) and everything they started,
rescanning, checking the start time before each signal, and escalating from TERM to KILL after
five seconds. The holder clears the record only after a pass finds nothing left. Outside processes
that merely use the run's directories, such as an editor or `tail -f`, are found by `lsof` and
reported in the job log or by the launcher. The lock waits up to five seconds and leaves them
running.

Before a run checks its commit out, it settles every record not cleared: it waits while the
record's holder still runs (its `lockf` was killed), and otherwise stops the record's processes and
clears it. When one survives SIGKILL for a minute, or a record, a registry or a registered
process's start time cannot be read, the run refuses to start, names what is left and exits 75;
`bun scripts/ci-local.ts --clear-run-records` forgets such records without stopping anything. A
launcher runs only a commit whose `ci-local-guard.ts` has its `PROTOCOL`; test an older commit
with that commit's own script. `--hold` and `--run` are internal.

The limits:

- The lock and the records under `~/.cache/hoorse-ci` are the gate's one authority. Do not delete
  or replace them during a run, and never clear a record by deleting the lock. Another HOME is
  another gate, and a launcher that predates run records ignores them.
- A detached process that no launcher registered, in a group made and orphaned between two of the
  watcher's passes, is only reported, and only when it uses the run's directories. A new launcher
  that detaches must use `ciCommand()`.
- A registered group whose leader is gone stays the run's while it has members, also in a later
  run's recovery, and stops counting once seen empty. A group ID reused after its group emptied
  unseen is taken for the run's.
- A process is its PID, its `ps` start time to the second and the boot. macOS cannot bind a signal
  to that identity, so a PID reused within the second, or between the last check and `kill()`, can
  still be signalled.
- CI is no sandbox: a job's code runs as you and can write a registry.

A test that starts a shell starts it as the leader of a group of its own and kills the group when
the test ends, fails or times out, then fails if anything in it survived
([process-groups.ts](../test-utils/process-groups.ts)). Bun's timeout signals only the process it
spawned. It also closes that process's pipes first and leaves SIGPIPE ignored, and macOS
`/bin/bash` then keeps a line it could not write and prints it again into every later `$(...)`: a
script that parses command output after an interrupt must check it
(`scripts/ci-local-guard.ts`'s guardian reap).

### Parallelism and caches

The gate runs build and test commands and their descendants at [utility QoS](#shared-machine).
A step holds CPU slots for the cores it was measured to keep busy (12 slots, or
`HOORSE_CI_CPU_SLOTS` on a smaller Mac; the app build holds 2, the app sweep 4 and then follows the
CPU by itself, plugin e2e 5 for its six workers, or 3 for its local half when other hosts take the rest, a Bun suite 1), and every step that
holds slots waits while less than 3 GB of memory is free, so the user's apps keep their share of
the machine. The daemon files mostly wait on real services (0.8 cores at three at a time), so
they run eight at a time. Each Bun suite passes `--timings` `--update-timings` with its own table
under `~/.local/state/hoorse-ci/timings/`, so `--parallel` starts the slowest files first; the
tables stay out of the repository, or a tracked table would change keys on every refresh.

Bun's install cache, the CI tools and the tested OpenCode live in the [shared cache](caching.md).
A job's Rust builds restore from the [mbx store](caching.md#the-rust-cache) when the host has mbx (`HOORSE_MBX`).
Keep release and native build caches out of test cleanup. Do not erase another run's directories or
restart services to recover from a single test timeout.
