# Caching

Every worktree and CI on a Mac share one cache under `~/.cache/hoorse` (`HOORSE_CACHE_DIR` overrides
it). It holds the tool caches every run uses and the slots that limit how many heavy
commands run at once. Builds and checks are not shared between worktrees; test results are shared
by content key ([reuse](testing.md#reuse)).

## What it keeps

| Path                | Contents                                                          |
| ------------------- | ----------------------------------------------------------------- |
| `bun-install-cache` | Bun's install cache (`bunfig.toml`; `BUN_INSTALL_CACHE_DIR` wins) |
| `tools/`            | CI's Bun (`bun-<version>`), Node and NSH symlink                  |
| `opencode/`         | The [tested OpenCode](testing.md#tested-binary-cache) binaries    |
| `test-results/`     | Content-addressed app test results, observations and `flakes.log` |
| `stage-results/`    | `nsh check` greens and generated types (local per host)           |
| `locks/`            | The heavy slots                                                   |

The Rust target the app's tests build (`CARGO_TARGET_DIR`) lives beside it in
`~/.cache/hoorse-nsh/cargo-target/<NSH commit>-<hash of the app's nsh.json, nsh.lock and Cargo files>`
for the gate, and per host and slot under `~/.local/share/hoorse-build/cargo-target` (or the devcache
volume) for `rb.sh`. A warm target makes the headless runner build take 3 s; a cold one takes 2-6
minutes of compiling, once for the app and once for `native/harness`. Tools that share a slot share
the target; two slots never do, and slots stay separate: one target shared by slots lets a rebuild
replace the runner while another slot's sweep runs it. The Rust compiler's outputs have a store of their own, outside this cache ([the Rust cache](#the-rust-cache)).
A host without mbx passes its own `RUSTC_WRAPPER`, `SCCACHE_DIR` and `SCCACHE_CACHE_SIZE` on to the gate's jobs
(`jobEnv`); NSH's cargo has not been shown to use them ([the sweep](testing.md#the-sweeps-schedule) has the
measurements).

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

## The Rust cache

A cold Rust target costs the app's tests most of their wall time. The crates `nsh check` and `nsh test`
build (`.nsh/rust`), and again those of `native/harness`, are about 1,000 compiles: 10 minutes and
4,100 CPU-seconds on a Mac at utility QoS. Any new target directory is cold: a new target key (the key
hashes every `nsh.json` without its version and build number, so a font-weight edit makes one and a release does not), another `rb.sh` slot, a new host. A target of an
unchanged key is warm: in a new checkout it recompiles only the path crates (`hoorse-crypto` and the other
native crates, 11 compiles, 12 s), and the runner is ready in 3 s.

The app's runner and `native/harness`'s share one target, and for a while each undid the other: NSH sets
`MACOSX_DEPLOYMENT_TARGET` from the manifest's macOS minimum (27.0 for the app, NSH's default 14.0 for the
harness), the C build scripts of `ring`, `zstd-sys`, `onig_sys` and `quickjs-jit-sys` rerun when it changes, and the
35 crates downstream of them recompile: 165 s and 1,200 CPU-seconds, once for every switch from one workspace
to the other, so a gate that ran both runners paid both. In a new tree against a copy of the gate's warm target, the
harness took 167 s and the app's runner after it 163 s; with the harness manifest declaring 27.0, 12.6 s
(the app, path crates), 3.4 s (the harness) and 0.5 s after that. Keep the two minimums equal
([ci-local.test.ts](../scripts/ci-local.test.ts) checks them). The same holds for any other NSH app built into
one target.

[mbx](https://github.com/jdx/mr-boxington) (Mr. Boxington) removes the rest of the cold cost: a new key, slot or host. It stores Cargo's compiler
outputs, build-script runs and links by content, under keys that name neither the checkout nor the target
directory, and restores them into any target. NSH starts `cargo` itself, so a job's `cargo` is a shim
that runs mbx ([rust-cache.ts](../scripts/rust-cache.ts)), first on the job's PATH. Measured on a 14-core Mac in
the gate's job environment at load 37, in a fresh target and with the store filled:

| Step                              | Without mbx (load 5-25) | With the store filled |
| --------------------------------- | ----------------------: | --------------------: |
| `nsh check` (describe and checks) |                    95 s |                  13 s |
| `nsh test`, the app's runner      |               380-410 s |                  13 s |
| `nsh test`, `native/harness`      |               127-132 s |                 6.5 s |
| `nsh build --release`             |                    38 s |                 3.7 s |

The first build under mbx compiles as before and fills the store, at no measurable cost (2,668 CPU-s
against 2,617). A restore costs about 30 CPU-seconds, mostly cloning files. A warm target does not slow
down: `nsh check` took 0.8 s through the shim and 0.7 s without it.

`HOORSE_MBX` names the binary and turns it on; `HOORSE_MBX_CACHE` moves the store
([host settings](development.md#host-and-device-settings)). Jobs rb.sh starts on a build host run through the shim in `~/.local/share/mbx-trial/shim`
(`RB_MBX=0` turns it off), with the store on the host (a fast volume where it has one, else
`~/.local/share/hoorse-build/mbx-cache`), so a run on any of them restores its crates from that store: seed a new host by running one
sweep on each slot at once (one `rb.sh --host <h>` run per slot, from as many worktrees), which fills the store and every slot's
target. A host's own `RUSTC_WRAPPER` (sccache) is dropped inside the shim, as `rb.sh` does: with one set,
mbx is bypassed (a warm store built in 73 s, not 4). Without a binary, jobs compile as before. A
target that cargo built without mbx rebuilds in full on its first build with it (the fingerprint
changes), so switch between gates, not during one. mbx prunes its own store (to 5% of the disk
by default, 46 GiB on a 1 TB Mac; `mbx gc --max-size 10GiB` trims it further).

sccache, tried first, is path-bound where it matters: crates with build scripts hash `OUT_DIR`, which
sits in the target directory. In a target at a new path it hit 81% (272 s, load 12-25); at the same path,
100% (74 s); mbx hit all of the app's crates at a new path in 21 s. sccache also leaves out proc macros
and build scripts' binaries (13% of its requests) and links.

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

Each CI run prunes under the gate lock: shared-cache stores unused for 14 days, abandoned stages and,
once the gate's Rust targets pass 20 GB together, every target but the one the run built in. Each NSH or
manifest change starts a new target of about 8 GB, and old ones can look fresh when a gate starts, so it
goes by size and not by age. Tools (each Bun version stays under its own `bun-<version>`), Bun's install
cache and the tested OpenCode binaries are never pruned.
