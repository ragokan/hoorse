# Status

Read this for the release state and next work. [MEMORY.md](MEMORY.md) owns working agreements;
[UPDATE.md](UPDATE.md) owns release procedures. Rewrite changed sections when work lands; git
history keeps earlier states.

## 0.1.0 (2026-12-17)

Hoorse 0.1.0, the first release (the app, the daemon, the CLI and Hoorse Beta), was released on 2026-12-17
([changelog](CHANGELOG.md)). Later Betas build toward 0.1.1 on `beta/0.1.1`. Nothing is published from this
repository; [UPDATE.md](UPDATE.md) owns building and installing a release.

| Part                  | State                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Version               | `0.1.0` in every `package.json` and in `packages/app/nsh.json`; app build `101000999`, beta builds `1010000NN`                                                                                                                                                                                                                                                                                                                                                                                                                        |
| Work card             | The [Work card](docs/work-card.md) is built: the plugin's record, tools, `work.state` and TUI section; the app's card (its wide column also lists the session's tasks), Work tab, header button and Needs You block; the needs push (a root's own items; a subagent has no card or `needs_user`) and sidebar attention. Watches are built                                                                                                                                                                                             |
| Hidden projects       | Hide (picker, Settings › Projects with Show) and the host's throwaway mark (`temporary`, temp roots and tmp/.tmp/temp segments) leave Hoorse's project lists; sessions stay in History and search. Needs the matching plugin ([data model](docs/data-model.md#plugin-storage))                                                                                                                                                                                                                                                        |
| Git (wp/git-features) | Daemon `git.*` RPCs, client, HostTransport and fixtures landed (commit `Daemon git RPCs`): status/diff/branches/commits/commitDiff/stage/unstage/discard/commit/checkout/stash/sync, with e2e + wire tests, plus `git.repos` discovery for nested repos; the fixed Git side-panel tab (always after Files, focused by the pressable composer pill and Repository rows; file list/tree, virtualized unified/split diff, stage/unstage/discard, repo switcher) is built in `features/git`; commit, branch, sync and history are Track C |
| NSH                   | `v0.10.0` (`138a434c0`), pinned in `packages/app/nsh.lock` and `packages/app/nsh.json` ([app guide](packages/app/AGENTS.md#nsh-version))                                                                                                                                                                                                                                                                                                                                                                                              |
| OpenCode              | V2, at the version in [`packages/protocol/src/opencode-version.ts`](packages/protocol/src/opencode-version.ts); installed separately                                                                                                                                                                                                                                                                                                                                                                                                  |
| Bun                   | `scripts/bun-version.txt`; `canary` follows the latest Bun 1.5 canary release tag                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| CI                    | GitHub-hosted: scrub guard, then the oc-plugin and app jobs once cc-proxy is readable; the root jobs run in the local gate ([testing](docs/testing.md#ci))                                                                                                                                                                                                                                                                                                                                                                            |
| NSH issues in flight  | [docs/nsh-upstream-issues.md](docs/nsh-upstream-issues.md)                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |

## Bundled fonts

Geist, Inter and Geist Mono ship in the app as WOFF2 variable fonts under the SIL OFL 1.1, registered before the
first frame, on the Mac, the desktop web app and the Android app ([design](docs/design.md#bundled-fonts), sources and
hashes in [assets/fonts/SOURCES.md](packages/app/assets/fonts/SOURCES.md)). Settings › Appearance's Interface and Code
font menus offer them with no installed-font check on the Mac and Android; the iOS app bundles no font, draws the
system font and shows no font rows. Only the saved choice is registered before the first frame (System registers
nothing): static imports of all three cost every launch ~20–30 ms more on the Mac, and lazy registration after the
first frame swapped fonts visibly (~110 ms later). The package scripts check that the macOS and Android packages hold
the fonts and their licence files and that the iOS packages hold none (`scripts/check-bundled-fonts.mjs`, `--none`;
`scripts/no-bundled-fonts.mjs` adds the `hoorse-no-bundled-fonts` resolve condition to the iOS mirrors' nsh.json).

## Trustme

Trustme is the household's build of the app, built from the same commit as Hoorse with its own identity
([UPDATE.md](UPDATE.md#trustme), [docs/trustme.md](docs/trustme.md)). Work in progress on `wp/trustme-web`, not yet merged
or released:

- **Web shell:** built by `trustme/web/build.mjs` with the Trustme manifest, PWA manifest/icons and `sw.js`; reads
  `/trustme/bootstrap.json` and dials `/ws/e2ee` with the pure-JS noble primitives (no plaintext fallback). The
  headless test against a fake daemon passes. The early deploy ships Hoorse's projects-as-agents UI.
- **Packaging:** `--trustme` works for macOS, Android, iOS device and iOS simulator, with optional `--beta-build N`;
  Android install-over checks the signing certificate first and never uninstalls, and the iOS script never installs on
  the iPad. Android notification icon and colour for both channels are in `ext/hoorse-push`.
- **Open:** Web Push subscription is blocked on contract additions (bootstrap VAPID public key and a Web Push
  subscription register/unregister RPC; the Expo token RPCs do not fit). The shell awaits the daemon static route and
  CSP from the daemon track; the Dashboard/agents UI and `/genui/frame` widgets come from their tracks. The
  beta-train wiring for Trustme is proposed but not applied to the Hoorse Beta train scripts.

## Open decisions

- **Quiet single-session archive RPC:** a new additive oc-plugin method could inspect and
  commit a quiet single session under the same archive/admission locks, removing one round trip and
  the duplicate inspection when no confirmation is needed; the app would use it only when the
  inspection requires no confirmation and keep `sessions.archive` for confirmed paths. Not
  implemented: it needs a coordinated plugin, protocol allowlist and app change across the pinned
  dependency.
- **Predictive back (Android):** opting in alone did not show back-to-home. Verify on NSH before
  deciding whether to add a native toggle.
- **Keyboard dismissal on touch:** verify the intended behavior on NSH (a fast flick dismisses the
  keyboard, a slow drag keeps it open) before choosing between on-drag and a distance rule.
- **Android phone checks to run on a device:** emoji, Turkish letters, autocorrect and the
  composing-word commit, app switch with a draft, rename, Settings and Add host fields, Back
  through Settings subpages, reopening from the recents card, and insets in Settings and sheets.
- **Outline and 2.6.0 automation wakes:** the prompt index reads `type: "user"` messages only, so an
  automation wake (synthetic since OpenCode 2.6.0) is missing from the outline and its reply marks the prompt
  before it. Listing it means a second paged read of synthetic messages with its own continuation cursor
  (`features/timeline/outline/prompt-index.ts`).
- **Plugin bundle for an AOT OpenCode:** the plugin's in-process code loads from disk interpreted, about 110 ms of
  CPU once per load; one minified bundle would take 45 ms, but the live checkout could no longer be edited in place.
  Not pursued ([why](docs/opencode.md#plugin-code-in-an-aot-opencode)). The plugin's own processes
  (`claude-launcher`, `mcp-supervise`) are AOT binaries.
- **OpenTunnel** stays on hold; Cloudflare tunnels stay the documented backup route. Revisit when
  opentunnel.xyz publishes terms, `@opentunnel/client` reaches 1.0 and its connection resets are
  fixed.

## Accepted limits

- **Concurrent writers:** config writes lack a lock shared across independent OpenCode processes.
  See [config ownership](docs/opencode.md#config-and-plugin).
- **Project catalog:** same-directory rows fold in the app without a Git or Location probe.
  Native IDs remain intact. For aliases and worktree grouping, see the
  [data model](docs/data-model.md#plugin-storage).
- **Accounts:** a cold Claude model probe can precede plugin setup. Claude placement and quota
  belong to cc-proxy. See [accounts](docs/accounts.md).
- **Config forms:** deleting individual fields or environment/header keys can require removing
  and recreating the entry. Clearing a defined prompt writes an explicit empty prompt.
- **Snapshot recovery:** busy resources can exhaust bounded recovery while prior data stays
  visible. Completion-metadata repair covers the latest native page. See
  [timeline synchronization](docs/timeline-sync.md#snapshot-recovery).
- **Local daemon management:** the app must be connected to the daemon that is actually running;
  cached host information is not enough.
- **Desktop package:** the Mac app is signed, not notarized, and installed by copy. There is no
  updater feed.
- **Beta push:** Hoorse Beta's Android push is unverified until it is tested on a device
  ([UPDATE.md](UPDATE.md#hoorse-beta)).
