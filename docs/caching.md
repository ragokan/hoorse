# Caching

Every worktree and CI on a Mac share one cache under `~/.cache/hoorse` (`HOORSE_CACHE_DIR` overrides
it). It holds the tool caches every run uses and the slots that limit how many heavy
commands run at once. Builds and checks are not shared between worktrees; test results are shared
by content key ([reuse](testing.md#reuse)).

## What it keeps

| Path                | Contents                                                          |
| ------------------- | ----------------------------------------------------------------- |
| `bun-install-cache` | Bun's install cache (`bunfig.toml`; `BUN_INSTALL_CACHE_DIR` wins) |
| `tools/`            | CI's pinned Bun, Node and NSH symlink                             |
| `opencode/`         | The [tested OpenCode](testing.md#tested-binary-cache) binaries    |
| `test-results/`     | Content-addressed app test results, observations and `flakes.log` |
| `stage-results/`    | Content-addressed `nsh check` greens (local per host)             |
| `locks/`            | The heavy slots                                                   |

Each worktree keeps its own `node_modules` (the NSH app in `packages/app` installs its own too): a
shared one can make typecheck read another branch's protocol.

The gate's lock, run records and trees live in `~/.cache/hoorse-ci` (`CI_CACHE`), and its
verdicts and job passes in `~/.local/state/hoorse-ci` ([CI](testing.md#ci)). Release artifacts
belong in a folder outside the repo ([build](../UPDATE.md#build)); keep nothing durable under
`~/.cache`.

## Commands

`bun run build:shared` waits for a [heavy slot](#heavy-commands), then runs its `:uncached` script
in your environment. The [wrapper](../scripts/cached.ts) forwards all arguments and `SIGINT`,
`SIGTERM`, and `SIGHUP`, and exits with the script's status.

`bun run t -- <file>... [-- <runner args>]` runs test files as CI runs them; a
`--files-from <list>` before the runner arguments reads file paths from a file, one per line,
beside the named files.

### Test files

`bun run t` runs each file in a heavy slot, from an environment built as a CI job's is
([job isolation](testing.md#job-isolation)) plus your test variables: `HOORSE_*`, `VITEST*`,
`BUN_TEST*` and `TZ`. It picks the [runner](testing.md#runners) by path: Bun for `*.test.ts` outside
the app. A file passes when Bun's JUnit report shows it ran a case and none failed; a file whose
cases all skipped does not pass. The NSH app's tests run under `nsh test` in `packages/app`;
`bun run t` refuses them.

## Heavy commands

`build:shared`, `bun run t` runs and CI runs each take one of `HOORSE_HEAVY_SLOTS`
slots (3 by default; 0 turns this off; [scripts/heavy-slots.ts](../scripts/heavy-slots.ts)). Builds
and test runs also wait while fewer than 3 GB of memory are free by `vm_stat`, the rule CI's steps
use; a CI run doesn't, because its steps wait themselves. A process holds a slot through `admit()`,
through a parent that passed it `HOORSE_HEAVY_ADMITTED=1` (a CI run's jobs carry it, and so does
every command a build or test run starts), or through a `lockf` on a slot above it. A wrapper
releases its slot only after its command exits, also when a signal stopped it.

The `vm_stat` memory floor applies only on macOS. Admission is advisory: if it fails (for
example, on an unwritable cache), the command runs after a one-line warning. A wait reports the
slot holders and free memory in one line and notes that `HOORSE_HEAVY_SLOTS=0` skips admission.
After 10 minutes the command runs without a slot, and the commands it starts count with it.

Slot 0 is `~/.cache/hoorse-heavy.lock`, which workers take with `lockf -k`; slots 1 and 2 are
`locks/heavy/1.lock` and `locks/heavy/2.lock`. A command under a `lockf` on any slot file counts
against the same budget. The launcher recognizes a slot by its path, so use that spelling.

A CI run takes its slot after the gate and holds it to the end, so its install never waits on an
agent. A launcher that holds a slot exits 75 instead of waiting when the gate is taken, because that
run may be waiting for its slot: `lockf -k ~/.cache/hoorse-heavy.lock bun scripts/ci-local.ts` exits
75 while another run holds the gate; run it again once that run ends. A launcher that goes away
while its run waits for a slot cancels the wait.

## Pruning

Each CI run prunes under the gate lock: shared-cache stores unused for 14 days and abandoned
stages. The pinned tools, Bun's install cache and the tested OpenCode binaries are never pruned.
