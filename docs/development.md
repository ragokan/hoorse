# Development

## Prerequisites

Use the Bun version in [scripts/bun-version.txt](../scripts/bun-version.txt), a stable release, and the
Node version CI pins in [scripts/ci-local.ts](../scripts/ci-local.ts) (`NODE`). The gate and `bun run t`
install that Bun under `~/.cache/hoorse/tools/bun-<version>`, checked against the SHA-256 in the release's
`SHASUMS256.txt`; release packaging uses that copy. A package script runs the first `bun` on PATH, so a
development Mac's default `bun` (`~/.bun/bin/bun`, ahead of any other Bun in a shell that builds, lints or
typechecks this repo) must report the pinned version. Don't `bun upgrade` it: it moves to the newest stable
release, ahead of the pin. Under Bun 1.4, `bun lint` is not a builtin: `lint` and `lint:fix` would run
themselves again forever. Install dependencies with `bun install --frozen-lockfile`, then run
`bun run build:shared`. Installs, builds and test runs share the tool [cache](caching.md) under
`~/.cache/hoorse`. Run package scripts with `bun run`. Leave Node on PATH for the
[test runners](testing.md#runners) and Knip. TypeScript is the native 7.x: `tsc` emits the client and protocol
declarations (`bun check` is the typechecker and does not read the package). The NSH app installs separately in
`packages/app` (`bun install` there) and needs the `nsh` toolchain; see `packages/app/AGENTS.md`.

### Which Bun runs what

What this repo runs itself is on the pinned Bun: the gate and CI, package scripts, the dev daemon and CLI,
and the release binaries (AOT, Apple silicon only). Two things stay on Bun 1.4:

- **Code inside OpenCode.** OpenCode 2.7.0, the latest release, embeds Bun 1.4.4
  (`BUN_BE_BUN=1 opencode --revision`), so the oc-plugin's in-process code runs there. Its `@types/bun`
  stays 1.4.4 so the typecheck rejects APIs from 1.5. `BUN_BE_BUN=1 <opencode> --no-env-file test --isolate <file>`
  (the binary `bun test-utils/opencode-binary.ts` installs) runs a plugin test file on that runtime.
  `packages/protocol` and `packages/client` use no Bun APIs: the app, the browser and OpenCode load them.
- **Types.** The server, the CLI, the scripts and the tests typecheck against `@types/bun` 1.5.0 (the server's
  devDependency); the plugin against 1.4.4. Bun hoists 1.5.0 to the root and keeps 1.4.4 under
  `packages/oc-plugin/node_modules`. A program that resolves `"bun"` from the plugin's folder loads both and merges
  their globals (a `test.each` overload error, an implicit `any` in a `Bun.build` plugin callback), so plugin code
  uses the `Bun` global and never `import … from "bun"`.

### Bumping Bun

A new Bun is one commit: `scripts/bun-version.txt`, `BUN_SHA256` in `scripts/ci-local.ts` (the
`bun-darwin-aarch64.zip` line of the release's `SHASUMS256.txt`) and the server's `@types/bun` (`bun add -d --exact
@types/bun@<version>` in `packages/server`) change together, then `bun run format`
(the formatter ships inside Bun, so it can change formatting) and the gate. Afterwards each Mac's default
`bun` takes the new version by hand, and programs compiled with the old Bun (the release and beta binaries,
the plugin's `claude-launcher`) keep it until they are rebuilt.

### Updating dependencies

`bun outdated -r` previews every workspace: Update is what `bun update` would take, Latest is the registry's.
`bun update -r --depth 0` moves each direct dependency to the newest version its range allows and writes
`bun.lock`; without `--depth 0` it also moves transitive packages. The NSH app has its own install, so run
`bun outdated` and `bun update --depth 0` in `packages/app` too. `bun update` leaves exact pins, `git+`
dependencies and `overrides` where they are. Never run `bun update --latest` without names: it rewrites the pins
below. To take a newer release of a pinned package, check the reason here first, then name it
(`bun update <package> --latest`) and edit the pin in the manifest.

| Package                        | Pin                    | Reason                                                                                                                                                                                                   |
| ------------------------------ | ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `@opencode/client` (root, app) | exact                  | Matches the tested OpenCode runtime.                                                                                                                                                                     |
| `cc-proxy`                     | commit and patch       | The plugin pins the reviewed cc-proxy commit.                                                                                                                                                            |
| `effect`                       | exact                  | `@opencode/plugin` and `@opencode/client` pin it, and the plugin shares the host's copy.                                                                                                                 |
| `lucide`                       | exact                  | The app's icons are generated from this version (`src/ui/icons/generate-icons.mjs`). A glyph a new version redraws stays as it was through that script's `KEPT`, until the maintainer picks the new one. |
| `typescript-6`                 | `~6.0`                 | An alias of TypeScript 6 for `ark emit`, which reads the JS compiler API ([precompiling](protocol-validation.md#precompiling)).                                                                          |
| `@types/bun`                   | exact                  | The plugin: the Bun OpenCode embeds. The server: the pinned Bun's release (both above).                                                                                                                  |
| `@types/node`                  | `^26`, plugin exact 24 | The Node that Bun 1.5 reports and CI runs, and the Node 24 types OpenCode builds with.                                                                                                                   |

Export build overrides in your shell. The root build and test aggregates ignore checkout dotenv
files; the server keeps loading its own server dotenv files.

Install OpenCode separately; Hoorse connects to a running service. See [service hosting](opencode.md#service-hosting)
and [release setup](../UPDATE.md). Use an isolated service for development tests. Files and daemon
administration can work while OpenCode is unavailable.

## Running the dev server

Run from the repository root. Set this private home in **each** terminal before the dev commands,
including agent shells:

```bash
export HOORSE_HOME="$PWD/.dev-home/hoorse-home"
bun run dev:server
```

| Process                                | Default endpoint                          |
| -------------------------------------- | ----------------------------------------- |
| Dev daemon (`bun run dev` is an alias) | `127.0.0.1:6869`                          |
| Installed daemon                       | Port 3737, according to its listen config |

Follow [UPDATE.md](../UPDATE.md#installed-identities) for installed identities and deployment.

The package scripts fix the daemon port at 6869. For another worktree, call the scripts
directly with a private home and a free port:

```bash
HOORSE_HOME="$PWD/.dev-home/hoorse-home" HOORSE_LISTEN=127.0.0.1:7870 ./scripts/dev-daemon.sh
```

### HOORSE_HOME

Repo launchers and `bun run cli -- …` honor a nonempty inherited `HOORSE_HOME`. An empty or unset
value falls back to `<checkout>/.dev-home/hoorse-home`. Agent shells can inherit `~/.hoorse`;
explicitly select the private path above before launching anything. Direct installed commands use
`~/.hoorse` unless selected otherwise. The directory holds the [retained daemon data](data-model.md).

Changing `HOORSE_HOME` leaves the native runtime shared. Use the
[OpenCode harness](testing.md#opencode-harness) for isolated tests and probes; never use a live
daemon or OpenCode service as an ad-hoc test fixture.

```bash
HOORSE_HOME="$PWD/.dev-home/hoorse-home" HOORSE_DEV_SEED_HOME=/absolute/source/home bun run dev:server
```

Seeding copies only `config.json`, never sessions, and skips copying into a nonempty target.
Requesting a seed still rewrites that target's listen address and CORS to the dev values.
`HOORSE_DEV_RESET_HOME=1` deletes the target before copying when seeding is requested. Inspect the
expanded target first; never seed or reset an inherited installed home.
The fallback dev home also gets dev listen/CORS config. With an explicitly selected home, the
daemon launcher's listen/CORS environment overrides apply to that run; the wrapper only rewrites
config when seeding is requested or `HOORSE_DEV_MANAGED_HOME=1`. See `scripts/dev-home.sh`.

### Native clients

The app is the NSH app in `packages/app`; [packages/app/AGENTS.md](../packages/app/AGENTS.md) owns
its build, test and packaging commands, and [android.md](android.md) covers Android. Only the
integrator opens a Mac window (`nsh run --target macos`); agents use `nsh check`, `nsh build` and
`nsh test` headlessly.

Point the app at the dev daemon's endpoint (`127.0.0.1:6869` by default), not the installed
daemon's local default (`127.0.0.1:3737`). The iOS simulator shares its Mac's loopback; for
loopback from an Android phone, use `adb reverse`.

## Workspace package builds

Shared package resolution depends on the consumer:

| Reader                          | Reads                                                     | Prerequisite           |
| ------------------------------- | --------------------------------------------------------- | ---------------------- |
| Bun daemon, CLI and their tests | Source through the `bun` export condition                 | None                   |
| The NSH app (`packages/app`)    | Shared client source and the shared protocol's AOT export | Root then app install  |
| Root typechecks                 | Shared `dist` output                                      | `bun run build:shared` |

The app install generates its ignored `packages/protocol/aot/` output. After editing shared
schemas, run `bun run prepare:protocol` in `packages/app` before a direct `nsh build`, `nsh test`,
or `nsh dev`. The packagers, device mirrors, and app sweep prepare it before starting NSH.

Run `bun run build:shared` after changing shared source for a typecheck against `dist`.

A producer's own build writes its `dist` in place, without the cache:

```bash
bun run build:client       # Protocol and client
```

When exports or files are removed, use `bun run build:client:clean` or `bun run build:shared`. An
ordinary TypeScript emit leaves old declarations behind, which can make a consumer appear to typecheck
against deleted APIs.

Keep `bun` before the other export conditions. Do not add it to an emitting tsconfig: its output
would then resolve shared source rather than declarations. The source-only server check is
`bun run typecheck:server`, which also covers the tests of every workspace package
([typechecking tests](testing.md#typechecking-tests)); the NSH app is checked by `nsh check`
instead, and root typecheck does not cover it.

Release scripts use `build:shared:once`; their `build:shared` waits for a
[heavy slot](caching.md#heavy-commands) like any other. Set `HOORSE_SHARED_BUILT=1` only after
building shared packages yourself; it lets parallel artifact builds read the same finished
output.

## CLI reference

`bun run cli -- <args>` runs this checkout's CLI through the dev-home wrapper, including its
inherited-home behavior. Set the private home first or pass an explicit selector before changing
anything. `hoorse --help` lists the commands.

```bash
bun run cli -- daemon status --json
bun run cli -- daemon config get opencode.service.mode
bun run cli -- host ls
hoorse --help
```

[Service hosting](opencode.md#service-hosting) covers OpenCode discovery and recovery.

Sessions, automations, Agents, models, worktrees and delegation use OpenCode and the plugin through
the app or native tools. Use the Hoorse CLI for daemon administration.

The CLI manages only the daemons on the Mac it runs on. `--home` picks the instance and wins over
`HOORSE_HOME`; to manage another Mac's daemon, run the CLI there. The CLI authenticates with the
instance's local credential. Put an admission password in `HOORSE_PASSWORD`, never argv.

## Compiled daemon and CLI

```bash
bun run build:binaries -- darwin-arm64
bun scripts/smoke-binary.ts artifacts/hoorse-darwin-arm64
```

`darwin-arm64` is the only release target: Hoorse ships for Apple silicon Macs, and Bun 1.5 compiles only
the platform it runs on. `build-binaries.ts` rejects any other target.

Release builds need a signing identity; isolated smoke builds use `--ad-hoc`. CI's `daemon-e2e` job
runs [smoke-binary.test.ts](../scripts/smoke-binary.test.ts), which builds the host's binary that way
into a temporary directory and smoke-tests it. Install OpenCode and deploy the plugin separately;
see [UPDATE.md](../UPDATE.md#build).

The compiled daemon/CLI includes source maps and enforces strict code-generation restrictions.
Bytecode changes `import.meta` behavior and disallows module-level await. Keep runtime entry work
inside async functions and use the compiled-runtime helpers instead of build-machine paths.
The smoke connects over WebSocket without a password, so password-required admission needs its own
test, and it does not prove a native OpenCode turn. Run it on each target architecture;
cross-compilation alone is not execution evidence.

`nsh build` writes the app's QuickJS bytecode under `packages/app/.nsh/out`. Package it with
`packages/app/scripts/package-macos.sh` or `package-mobile.sh`.
Signing and installation belong to [UPDATE.md](../UPDATE.md#sign-the-mac-builds).

`hoorse daemon service --binary /absolute/hoorse --home /absolute/home` prints a launchd agent; it
does not install or start one. It captures PATH (`--path`
overrides it). Follow [OpenCode provisioning](../UPDATE.md#opencode-provisioning)
for the native runtime environment.

## Logs and profiling

Daemon logs live at the path reported by status, normally `$HOORSE_HOME/daemon.log`.
`HOORSE_LOG_LEVEL=trace` enables detailed transport/service diagnostics. Daemon warnings and
errors also enter the [problem log](diagnostics-log.md), which Settings → Logs reads.
OpenCode has separate native service logs. Check the process that owns the failing operation.

The NSH app's logs are in its data directory (`logs/` under `process.dataDir`):
`~/Library/Application Support/Hoorse/logs` on the Mac. Headless tests print to the terminal.

Use headless test timings and `--target web` screenshots as described in `packages/app/AGENTS.md`.
Remove probes that do not explain a measured cost.

## Host and device settings

Real machines, devices and accounts stay out of the repo: the scripts take them from the environment,
and from `~/.config/hoorse/devices.env` when that exists (`KEY=value` lines, mode 600). The shell scripts
(`device-test.sh`, `package-mobile.sh`) source the file, and `scripts/devices-env.ts` loads it for
`scripts/ci-local.ts` and `scripts/ci-sweep-shards.ts`. A variable already in the environment wins.

| Variable                     | Read by                                                    | Meaning                                                                                                                                              |
| ---------------------------- | ---------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `HOORSE_PHONE_ADB`           | `device-test.sh phone`, `package-mobile.sh --device phone` | The physical Android phone's adb service name (`adb-<serial>-<id>._adb-tls-connect._tcp`)                                                            |
| `HOORSE_PHONE_WINDOW_END`    | the same                                                   | The epoch second the window granted for the phone ends; both scripts refuse without it and after it                                                  |
| `HOORSE_IPAD_UDID`           | `package-mobile.sh ios-device`, `ios-profile`              | The paired iPad's UDID                                                                                                                               |
| `HOORSE_APPLE_TEAM`          | the same                                                   | The paid Apple team ID that signs device builds                                                                                                      |
| `RB_SH`                      | `ci-local.ts`, `ci-sweep-shards.ts`                        | Path of the build-runner script `rb.sh`. No default: without it the headless sweep runs locally                                                      |
| `HOORSE_SWEEP_HOSTS`         | the same                                                   | Comma-separated host names that share the headless sweep. No default: unset, one local sweep                                                         |
| `HOORSE_SWEEP_CAPS`          | the same                                                   | `host=n,host=n`: the most sweep shards a host takes while another host can. No default: no cap                                                       |
| `HOORSE_DEVCACHE`            | `ci-local.ts`, `test-cache.ts`                             | A mounted shared volume: cargo targets go to `hoorse-nsh/cargo-target` when `hoorse-nsh-mirrors` exists there, test results to `hoorse-test-results` |
| `HOORSE_MBX`                 | `ci-local.ts`, `cached.ts`                                 | The mbx binary that caches Rust builds ([the Rust cache](caching.md#the-rust-cache)). No default: without it, jobs compile as before                 |
| `HOORSE_MBX_CACHE`           | the same                                                   | The mbx store. Default `~/.local/share/hoorse-build/mbx-cache`                                                                                       |
| `HOORSE_TEST_RESULTS_REMOTE` | `test-cache.ts`                                            | `host:path` (or a directory) to sync test results with when `HOORSE_DEVCACHE` is not mounted                                                         |

The iPad simulator is not a setting: `device-test.sh ios` and `package-mobile.sh ios-simulator` find the
available simulator named "Hoorse NSH iPad" on the host they run on, and print the `xcrun simctl create`
command when there is none. See [mobile.md](../packages/app/docs/mobile.md) for the device targets.

## Dependency patches

Bun applies root `patchedDependencies` during install. Compare a new package release with
the old patch first; if upstream covers the bug, remove the old patch entry and file and keep
its regression test. Otherwise run `bun patch <package>@<new-version>` from the root. Reapply
the remaining changes in the directory Bun prints, then run `bun patch --commit <directory>`.
Patch the entrypoints each consumer resolves: a package's source and built output can differ.

After `bun patch --commit`, remove the old patch entry and file, delete that package's installed
directory, and run `bun install` to refresh the lockfile and apply the new patch.
Rebuild affected native targets after changing a native patch.
