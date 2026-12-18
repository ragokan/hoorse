# Hoorse

Hoorse monitors and controls [OpenCode](https://opencode.ai) sessions from your phone, tablet and
desktop. Your code stays on your machine: each app connects straight to a small daemon that runs
beside OpenCode.

- **App** (`packages/app`): one [NSH](https://nsh.dev) app for macOS, iPad and Android phones.
- **Daemon** (`packages/server`): a Bun daemon that bridges OpenCode to the apps over an
  authenticated WebSocket and keeps files, push notifications and a problem log.
- **CLI** (`packages/cli`): the `hoorse` command that installs and administers the daemon.
- **Shared packages:** `packages/protocol` (wire schemas) and `packages/client` (the daemon client).

OpenCode V2 runs the sessions. Install it separately: Hoorse neither bundles nor upgrades it.
hoorse-oc-plugin ([oc-plugin](packages/oc-plugin/README.md), `packages/oc-plugin`), an OpenCode
plugin, supplies delegation, account and host policy. It works on its own in any OpenCode and never
imports Hoorse. Its dependency [cc-proxy](https://github.com/ragokan/cc-proxy) is a pinned private
git dependency.

## Develop

You need [Bun](https://bun.sh) at the version in `scripts/bun-version.txt` (`canary`: the latest canary build, `bun upgrade --canary`) and, for the app, the
[NSH](https://nsh.dev) nightly `f8a249d` (see [the app guide](packages/app/AGENTS.md#nsh-version)).

```bash
bun install --frozen-lockfile
export HOORSE_HOME="$PWD/.dev-home/hoorse-home"   # a private home for the dev daemon
bun run dev                                       # dev daemon on 127.0.0.1:6869
bun run typecheck && bun run lint
bun run t -- <test files>                         # tests with CI's runners and environment
```

The app has its own install and toolchain: `bun install --frozen-lockfile`, then `nsh check`,
`nsh build` and `nsh test` in `packages/app`.

## Where to start

- [AGENTS.md](AGENTS.md): repository rules and the docs index
- [docs/product.md](docs/product.md): what Hoorse is and is not
- [docs/architecture.md](docs/architecture.md): system boundaries
- [docs/development.md](docs/development.md): setup, dev home, builds and the CLI
- [docs/testing.md](docs/testing.md): runners, the isolated OpenCode harness and CI
- [UPDATE.md](UPDATE.md): building, signing and installing a release
- [STATUS.md](STATUS.md) and [MEMORY.md](MEMORY.md): current state and working agreements
- [CHANGELOG.md](CHANGELOG.md)

## CI

GitHub Actions runs on GitHub-hosted runners only. A scrub guard (gitleaks and a pattern check for
personal infrastructure) gates every push and pull request. The oc-plugin and NSH app jobs install
the private cc-proxy git dependency with a read-only deploy key over SSH
(`scripts/ci-private-deps.sh`); forks and outside PRs skip them. The root workspace jobs run in the
local gate, `bun scripts/ci-local.ts`; see [testing](docs/testing.md#ci).

## License

Apache-2.0. Hoorse contains portions of software licensed under the Apache License 2.0; see
[LICENSE](LICENSE). The Mac app, the desktop web app and the Android app bundle the Geist, Geist Mono and Inter variable fonts under the SIL Open Font
License 1.1 (the iOS app bundles none); their sources, versions and hashes are in
[packages/app/assets/fonts/SOURCES.md](packages/app/assets/fonts/SOURCES.md).
