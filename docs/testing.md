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

## Test doubles

Do not mock away the transport, native runtime or persistence whose behavior you need to prove.
The [OpenCode harness](#opencode-harness) runs a real service with isolated state; its
[fake model](#fake-model) stands in for the upstream model, so no model account is needed.

## Fallible user actions

Every fallible user action needs visible pending, success and failure behavior. Test recovery in
the same context. Logs alone are not user feedback. Inspect screenshots. [qa.md](qa.md) owns the
evidence/platform bar.

## Runners

Run a single affected file from its package. Never run the whole workspace suite locally unless
explicitly asked; the CI gate and other agents use the same machine. From the repository root,
`bun test` reads only the root `bunfig.toml`: the package preloads, including the server's 30 s
default timeout, do not apply, and a case that takes more than Bun's 5 s default fails with a
timeout even though it passes from its package.

| Code                                           | Runner                                                                                         |
| ---------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| Server, protocol, client, CLI and root scripts | `bun test --isolate ./path/to/file.test.ts`                                                    |
| oc-plugin (`packages/oc-plugin`)               | `bun run test ./path/to/file.test.ts` there: a private home and PATH                           |
| App units (NSH, `packages/app`)                | `nsh test <file>` there; CI runs the headless sweep in `packages/app/scripts/test-headless.sh` |

From the repository root, `bun run t -- <file>...` picks the Bun runner for each Bun test file and
runs it from a CI job's environment, in a heavy slot ([test files](caching.md#test-files)). It
refuses the NSH app's files: those run under `nsh test` (see [app fixture](#app-fixture)).
On a fresh clone, run `nsh check` in `packages/app` once before `bun run knip`: root knip resolves
the app's `nsh` imports through the generated `.nsh/tsconfig.json`. CI's install phase generates
it before the checks job.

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

Build shared packages first for Node consumers of the workspace packages; see
[development.md](development.md#workspace-package-builds). Bun package preloads generate protocol
validators, not shared declarations. Root `bun run typecheck` regenerates validators too.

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

### Shared machine

A build Mac often runs CI beside its user's daemon, OpenCode and apps and other agents' test runs.
Run heavy standalone commands with the gate's macOS utility QoS clamp (`taskpolicy -c utility`).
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
one behind. Stop the service and its fake model in nested `finally` blocks, service first. Custom
service/replacement fixtures must use `spawnTestProcess` from `test-utils/opencode-process.ts`
rather than a detached spawn with ignored stdin: a plain `Bun.spawn` supervisor once outlived a
cancelled CI run and later took the installed service's port. CI reaps its owned job processes; an agent's run has no such cleanup. A shared service started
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
(`CC_PROXY_DEPLOY_KEY`, created by `scripts/ci-keys.sh`) over an SSH host alias
(`scripts/ci-private-deps.sh`); `deps-access` probes with the key when it exists and anonymously
otherwise, so forks and outside PRs skip those jobs with a notice and the run succeeds. The
`plugin` job runs oc-plugin's typecheck, lint and tests (`bun run test`, its private home). The
app jobs are the app check, a
release-bundle build, the headless sweep (five shards, balanced by measured file time) and
experimental Android-emulator and iOS-simulator device tests (the iOS job also runs the
`*.screens.test.*` set, on a simulator named "Hoorse NSH iPad" like `scripts/device-test.sh`).
Packaging and signing never run there.

GitHub caches, all keyed by OS and architecture and never holding secrets (deploy keys live in
`~/.ssh`, outside every cached path): the Bun install cache (`~/.cache/hoorse/bun-install-cache`,
where `bunfig.toml` puts it), the NSH release tarball (keyed by the pinned SHA-256), and the Cargo
registry and git checkouts (keyed by the Rust version and the `Cargo.lock` files) save from every
run. The cargo target dir (`CARGO_TARGET_DIR`, incremental artifacts pruned before saving) and
the Android SDK/AVD save only on push, never from PRs, and restore with fallbacks that keep the
same OS, Rust version and NSH release - that split protects the 10 GB per-repo quota, which the
target dirs (roughly 1-3 GB each for macOS, Android and iOS) and the SDK (roughly 2 GB) would
otherwise eat from both sides. PRs restore the newest push cache. sccache was rejected for the
target dir: NSH drives cargo itself, and a warm target cache also preserves build-script and
incremental outputs that sccache does not cache.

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

### Reuse

Each job lists the packages it reads in the script's `JOBS` table (`scripts/ci-local.ts`). A job's
key hashes the pinned tools, its definition (paths, commands and the job environment), every
tracked file under its paths, and every file its code reaches outside them: relative paths in
string literals (imports, `new URL(…, import.meta.url)`, `resolve(dir, "../…")`), followed
transitively through tracked files (`scripts/ci-reach.ts`, which resolves each reference with
Bun), plus `bunfig.toml` preloads.
An extensionless reference reaches every file it can resolve to.
Type-only imports are skipped, since no runtime loads them, and so are packages imported by name:
list those among the job's paths. That is how a job reads the parts of `scripts/` and `test-utils/`
it uses, and nothing else of them: a comment in a script no job reaches reruns only `format`,
`checks` and `scripts`. A pass is recorded under `~/.local/state/hoorse-ci/inputs/<key>/`, and every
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

The app sweep's result cache (`scripts/test-cache.ts`, `~/.cache/hoorse/test-results/`) is keyed
per test file and target by the test's Bun.build import closure, the NSH-observed bundle sources
of the entries it opens (`.nsh/test/build/<pid>-*/N.js.map`), global inputs (`nsh.json`,
`nsh.lock`, `theme.json`, the protocol AOT digest, Rust sources under `native/` and `ext/`, the
harness and fixtures) and the exact toolchain: NSH version string and binary hash, pinned Bun and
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

The headless sweep is sharded across hosts when the gate runs on one of them and the build-runner
script `rb.sh` is installed (`RB_SH` is its path, with no default): `scripts/ci-sweep-shards.ts` runs one
shard per host — its own directly in the gate tree, the others through `rb.sh` — with
`HOORSE_SWEEP_SHARD=i/n`, balanced by the measured per-file seconds in
`packages/app/scripts/test-headless-times.json` (regenerate it from a sweep log with
`bun packages/app/scripts/test-headless.mjs --record-times <log>`). `HOORSE_SWEEP_FILES=<path>`
restricts a sweep to the newline-separated files in `<path>`. `HOORSE_SWEEP_HOSTS` sets the
comma-separated host names (short names; unset, there are none and one local sweep runs),
`HOORSE_SWEEP_SHARDS` their count, and `HOORSE_CI_LOCAL_SWEEP=1` forces one local sweep (also the
fallback on a host without `rb.sh`, or one not in `HOORSE_SWEEP_HOSTS`). `RB_SH`, `HOORSE_SWEEP_HOSTS`,
`HOORSE_DEVCACHE` and `HOORSE_TEST_RESULTS_REMOTE` belong to the machine, not the repo: set them in
`~/.config/hoorse/devices.env` ([host and device settings](development.md#host-and-device-settings)). Each shard log is kept as
`sweep-shard-<i>-<host>.log` beside the job log; the summary merges their `N run, M cached`
counts and cached files.

The app job's `nsh check` is cached by a
stage key like the test key — global inputs, every file of the app and protocol trees, the exact
NSH build and toolchain — under `~/.cache/hoorse/stage-results/`. A cached green is skipped with
`cached (green at …)` in the log; a red deletes the green for that key (strict), and
`--no-cache` bypasses the cache while still recording a green or removing a red key. Install's
generated-types `nsh check` always runs: a cached green writes no files, and knip needs
`packages/app/.nsh/tsconfig.json` in the fresh tree.

For CI reuse, documentation means `docs/`, root `*.md`, any `README.md`, `AGENTS.md` or
`CLAUDE.md` and `LICENSE`. A Markdown fixture under a package's `src` is a test
input. Root files, the protocol
and client packages are every job's inputs except the app job's, which reads only `packages/app/`
(the app vendors its own protocol and client copies). Keep a job's paths complete when it starts
reading another package by name, or a file by a computed path: a job that reads a file outside its
paths and its reach can be reused after that file breaks it.

### Reading a result

A run writes to `~/.local/state/hoorse-ci/<full-sha>/`:

- `result`: the default gate's `pass` or `fail`; a `--full` pass writes it too. `result-full` is
  `--full`'s `pass` or `fail`.
- `summary.txt`: the latest run's job results, wall time, CPU-seconds and notes.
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

To classify a red job, run the gate on the commit again: it repeats only the failed units. A unit
that fails the same way again is a regression. One that passes is a flake: its pass names the failed
run, a later `reused` row says `passed after a failure`, a follow-up note records it, and it
still needs a root-cause fix.

### Jobs

`bun scripts/ci-local.ts --jobs` lists them; `JOBS` in `scripts/ci-local.ts` defines them.

- `install` runs once for all jobs: dependencies (root and the app's), the shared build, the tested
  OpenCode and the NSH symlink. `format` (`bun fmt --check`) runs before it; every other job starts
  once it passes.
- `checks` is typecheck, lint and knip; `scripts` is the root script tests; `shared-units` is the
  protocol and client Bun suites.
- `cli-units` runs CLI files that start no daemon or OpenCode service; `daemon-e2e` runs the
  [daemon manifest](../test-utils/opencode-ci.ts), CLI daemon and binary smoke.
- `server-units` runs server unit files, without the files `SERVER_UNRUN` names.
- `harness` runs the OpenCode harness type check and tests that start real services.
- `plugin-units` and `plugin-e2e` run oc-plugin's tests (`packages/oc-plugin`), split by whether a
  file starts OpenCode services (`*.e2e.test.ts` and `PLUGIN_SERVICE`), each under the plugin's
  private home and PATH (`packages/oc-plugin/test-utils/private-home.ts`); `checks` also runs its
  typecheck and lint. Every plugin test file runs in exactly one step (ci-local.test.ts). A change
  to oc-plugin reruns every package job too: the protocol imports it.
- `app` runs the NSH app: its own install, `nsh check`, the release-bundle check
  (`packages/app/scripts/check-release-bundle.mjs`) and the headless sweep
  (`packages/app/scripts/test-headless.sh`: every `*.test.ts(x)` in the app — `src/`, `ext/`,
  `dev/`, `native/harness/` and `App.test.tsx` — each test file in its own process, up to four at
  a time, device and screens tests left out; unchanged files are skipped by the result cache),
  then the app's script checks (`packages/app/scripts/test-scripts.sh`: `node --test
  scripts/*.test.mjs` and `package-local-test.sh`).

A job runs its later steps after a failed one, so one run shows every red step. A new workspace
package needs a job, or a step and its path in an existing job, in `JOBS`. A server test file that
runs in no step goes in `SERVER_UNRUN` with its reason; none does today. Hoorse's daemon and app
jobs load oc-plugin from the same tree.

### Job isolation

A run checks the commit out once, under `~/.cache/hoorse-ci/trees/<sha>/gate`; its `install` job
installs the root and app dependencies, builds the shared packages and installs the tested OpenCode
there for every other job.

Each job gets a private `/tmp/hoorse-ci.*` temp directory and Hoorse home. Its environment is built
from nothing: HOME, USER, `LANG=en_US.UTF-8`, `CI=true`, a PATH of the pinned Bun, Node and NSH
symlink plus `~/.cargo/bin` and the system directories, the cache directories and the tested
OpenCode. Agent shells carry `NODE_ENV=production`, provider keys, `OPENCODE_*` and the installed
`HOORSE_HOME`; none of it reaches a job. Setup fails when `claude` resolves on the job's PATH. The
private plugin dependency installs over HTTPS through the existing credential helper. The script
pins Bun and Node (`BUN` in `scripts/bun-version.txt`, `NODE` in `scripts/ci-local.ts`) and
downloads them, checksum-verified, into the shared cache. The NSH binary is symlinked from this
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
`HOORSE_CI_CPU_SLOTS` on a smaller Mac; the app build holds 2, the app sweep 4, a Bun suite 1), and every step that
holds slots waits while less than 3 GB of memory is free, so the user's apps keep their share of
the machine. The daemon files mostly wait on real services (0.8 cores at three at a time), so
they run eight at a time. Each Bun suite passes `--timings` `--update-timings` with its own table
under `~/.local/state/hoorse-ci/timings/`, so `--parallel` starts the slowest files first; the
tables stay out of the repository, or a tracked table would change keys on every refresh.

Bun's install cache, the pinned tools and the tested OpenCode live in the [shared cache](caching.md).
Keep release and native build caches out of test cleanup. Do not erase another run's directories or
restart services to recover from a single test timeout.
