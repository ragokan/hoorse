# Status

Read this for the release state and next work. [MEMORY.md](MEMORY.md) owns working agreements;
[UPDATE.md](UPDATE.md) owns release procedures. Rewrite changed sections when work lands; git
history keeps earlier states.

## 0.1.5 (2026-12-19)

Hoorse 0.1.5 (the app, the daemon, the CLI and Hoorse Beta) was released on 2026-12-19 from Beta 51 on `beta/0.1.5`. It is
a cleanup: it removes the shims for hosts and saved data from before 0.1.4, moves custom code onto Bun, NSH, OpenCode
(`@opencode/client` is now a runtime dependency of the plugin) and the plugin's own helpers, and deletes tests that could
not fail or repeated others. Its [changelog](CHANGELOG.md) section also has the sidebar's link line, the Work card link
menu, the Board's Not assigned and Table menus, searchable pickers on NSH Command, OpenKodo in Usage and Trustme's Gemini
Helium. `MIN_DAEMON_VERSION` is 0.1.4 and the wire keeps what 0.1.4 peers require. Two saved-data readers stay by
decision: the saved-host rows this build can't read (hidden, written back unchanged: [connected hosts](docs/connected-hosts.md))
and the registry's row-embedded passwords from older builds. The hosts' live plugin checkouts are on `3f1e8c06`, whose
oc-plugin equals the release's, so OpenCode was not restarted for it; OpenKodo reads each host's
`~/.config/opencode-improved/openkodo-key`. Trustme's checkout is still 0.1.1; its line has carried Helium's instance-config and plugin
parts since 2026-12-21 (below).
Hoorse 0.1.4, 0.1.3, 0.1.2 and 0.1.1 were released on 2026-12-18 and Hoorse 0.1.0 on 2026-12-17. Later changes reach the
beta train first. Nothing is published from this repository; [UPDATE.md](UPDATE.md) owns building and installing a release.

**After 0.1.5: OpenCode 2.6.7 (2026-12-22, unreleased).** `main` raises the tested OpenCode to 2.6.7; the plugin's peer
and watch wakes were ported to 2.6.5's doorbell with 2.6.6 ([changelog](CHANGELOG.md), PR 1). It runs on every host:
`hoorse-live` is at `45ec840e` on the three Macs, which run the AOT 2.6.7 build, and Trustme runs that build too, with the
same plugin changes on its unchanged 0.1.1 checkout. `beta/0.1.6` starts at `10e678dd`, before 2.6.7: Beta 52 (0.1.5,
build `101050052`) is on the three Macs, the iPad and the S25. The installed Hoorse daemons stay 0.1.5 and warn that
2.6.7 is newer than tested until the 0.1.6 release.

**0.1.6 train (2026-12-23, local branch `beta/0.1.6`, not pushed).** Built from the Paseo comparison: Git writes, file names,
Trustme member access, Stop/archive/worktrees (Beta 53), then pull request watches, chat sync and rewind, the composer and
Git reads (Beta 55), all on the NSH nightly. The [changelog](CHANGELOG.md#unreleased) lists them. Visible changes went in
without image approval, each in its own commit; before and after images are in `~/coding/hoorse-reports/wave1` and
`wave2`. Beta 56 (0.1.5, build `101050056`, commit `37f51ce8`: copying from an Attention block, and the newest NSH nightly) is on two of the Macs; the iPad and the S25 still have Beta 52. One Mac's `hoorse-live` is at the train's `d6e442d7`, so its agents do not yet get the `needs_user` text that asks for commands in a code block; plugin fixes work on the other hosts only once theirs is too. `experimental.media_blob`
([stored media](docs/opencode.md#stored-media)) is supported and off on every host until the maintainer decides. GitHub's
app job needs a mirror of the nightly's files before this branch is pushed. Trustme's daemon has run the member access fix
(`853183cc`, its 0.1.1 line) since 2026-12-23; its passwords and keys still need replacing.

**Trustme on 2026-12-21.** PR 2 is on `main` and Trustme's 0.1.1 line: GenUI replay reads a stored `spec`, `patches` or
`edits` that the model sent as a JSON string (OpenCode ran those calls after its input repair, but the card stayed on "This
card is still being drawn."), and Gemini 4 Hydrogen joins Neon and Helium. Trustme's checkout is at `c8509306` (branch
`trustme-0.1.1-oc266`, kept locally), whose generator declares Helium again (the 2.6.6 upgrade's bootstrap had dropped the
hand-added entry). Its hotfix build `101011000` (0.1.1, the release's build plus one) is on the Mac app, the S25 and the
web shell.

**Trustme Clear chat (PR 3, on `main` at `e648302d`; not on the beta or Trustme yet).** The agent page's chat tabs (the Chats sheet
on a phone) get Clear chat: OpenCode's revert to the chat's first prompt, committed, so the chat keeps its id for its
schedules and the agents that message it. The daemon tells the apps when a main chat's revert commits, so the Dashboard's
last message clears. The same branch fixes the tasks pill after any rewind: a read that failed while an event made it
stale now runs again (`core/ext/resource.ts`). Subagent chats under a cleared chat are not deleted. Before/after frames:
`~/coding/hoorse-reports/trustme-clear-chat/`. Reaching Trustme needs its 0.1.1 line to take the commit, a daemon
restart and new app builds.

**Chat message width (unreleased).** Long pasted text wraps inside the existing user message width. See the
[unreleased changelog](CHANGELOG.md#unreleased).

| Part                  | State                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| --------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Version               | `0.1.5` in every `package.json` and in `packages/app/nsh.json`; app build `101050999`, beta builds `1010500NN`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| Work card             | The [Work card](docs/work-card.md) is built: the plugin's record, tools, `work.state` and TUI section; the app's card (its wide column also lists the session's tasks), Work tab, header button and Attention block (a `needs_user` item has no badge, push, sound or sidebar status). Watches are built                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| Board                 | The [Board](docs/board.md) is built: a sidebar row after Machine (hideable; its Needs you count in the tooltip), one GitHub project's columns or Table with each issue's pull requests in its card, the item page (a sheet on a phone), Start session from an item, the item writes (project Status, Assign to me, Watch), the Sources sheet, and the Work card's Open on the Board. One host reads for every device (a host that keeps the Board fresh when one is connected: `boardRefresh`, off unless set), through the token in `~/.config/hoorse/.env` (`HOORSE_BOARD_GITHUB_TOKEN`, limited to `HOORSE_BOARD_OWNERS` when set) or the host's own `gh`, and through the plugin's `board.*` RPCs, so the app, daemon and plugin must match; the daemon pushes Board alerts; the Project view needs the `read:project` scope; Trustme builds do not draw its links. Frames: the web target (wide) and the Android emulator (phone) |
| Hidden projects       | Hide (picker, Settings › Projects with Show) and the host's throwaway mark (`temporary`, temp roots and tmp/.tmp/temp segments) leave Hoorse's project lists; sessions stay in History and search. Needs the matching plugin ([data model](docs/data-model.md#plugin-storage))                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| Git (wp/git-features) | Daemon `git.*` RPCs, client, HostTransport and fixtures landed (commit `Daemon git RPCs`): status/diff/branches/commits/commitDiff/stage/unstage/discard/commit/checkout/stash/sync, with e2e + wire tests, plus `git.repos` discovery for nested repos; the fixed Git side-panel tab (always after Files, focused by the pressable composer pill and Repository rows; file list/tree, virtualized unified/split diff, stage/unstage/discard, repo switcher) is built in `features/git`; commit, branch, sync and history are Track C                                                                                                                                                                                                                                                                                                                                                                                                  |
| NSH                   | nightly 2026-12-23 (`58f2f64`) on `beta/0.1.6`, `v0.10.1` (`b799cb0`) on `main`; pinned in `packages/app/nsh.lock` and `packages/app/nsh.json` ([app guide](packages/app/AGENTS.md#nsh-version))                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| OpenCode              | V2, at the version in [`packages/protocol/src/opencode-version.ts`](packages/protocol/src/opencode-version.ts); installed separately                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| Bun                   | `scripts/bun-version.txt`: a stable release; a bump is a deliberate commit ([bumping Bun](docs/development.md#bumping-bun))                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| CI                    | GitHub-hosted: scrub guard, then the oc-plugin and app jobs once cc-proxy is readable; the root jobs run in the local gate ([testing](docs/testing.md#ci))                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| NSH issues in flight  | [docs/nsh-upstream-issues.md](docs/nsh-upstream-issues.md)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |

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
([UPDATE.md](UPDATE.md#trustme), [docs/trustme.md](docs/trustme.md)). Work in progress on `wp/trustme-daemon` (the
integration branch), not yet merged into main or released:

- **Daemon:** per-person agents (one owner, explicit shares, archived agents hidden from everyone), activity per agent
  (last message, running, waiting requests, the person's unread count) with `trustme.agent.read`, agent settings and
  creation, and device sign-in (one-time code, redeem on loopback or tailnet only, hashed device tokens, a device-only
  E2EE path, sign-out closes the device's sockets). Deployed to the household host.
- **App:** the sidebar with state groups (track A), agent settings and archive with owner-only edits (track B), and
  the Dashboard with Inbox, Schedules and Today (track C) are merged. The Trustme OpenCode plugin re-reads the agents
  when `trustme-agents.json` changes. Track F (sign in with a code, the built-in Trustme host, Settings → Devices) is
  merged; packaging reads the server from the host-only `TRUSTME_SERVER_FILE`. Track E's Settings (Profile, Providers &
  Google, Archived agents, Devices on every platform, no Host group) is merged with its daemon RPCs; Google sign-in waits
  for the host's OAuth client file. Track D's agent page (header with Files, Settings and chat tabs; the phone chats
  sheet; GenUI from a runtime registry; no Open in Zed, MCP or diff chips, or Ctrl E hint in Trustme's chats) is
  merged. On the web, widget cards load the daemon's `/genui/frame` by URL (size, prompts and links reach the app);
  the live web shell needs a rebuild to get it.

- **Web shell:** built by `trustme/web/build.mjs` with the Trustme manifest, PWA manifest/icons and `sw.js`; reads
  `/trustme/bootstrap.json` and dials `/ws/e2ee` with the pure-JS noble primitives (no plaintext fallback). The
  headless test against a fake daemon passes. The early deploy ships Hoorse's projects-as-agents UI.
- **Packaging:** `--trustme` works for macOS, Android, iOS device and iOS simulator, with optional `--beta-build N`;
  Android install-over checks the signing certificate first and never uninstalls, and the iOS script never installs on
  the iPad. Android notification icon and colour for both channels are in `ext/hoorse-push`.
- **Open:** the device path through the tunnel waits for an Access bypass on `/trustme/device/*`; until then native
  apps sign in over the tailnet only. Web Push subscription is blocked on contract additions (bootstrap VAPID public key and a Web Push
  subscription register/unregister RPC; the Expo token RPCs do not fit). The shell awaits the daemon static route and
  CSP from the daemon track; the Dashboard/agents UI comes from its track. The
  beta-train wiring for Trustme is proposed but not applied to the Hoorse Beta train scripts.

## Open decisions

- **Board:** a host's reader account is the token in `~/.config/hoorse/.env` when one is set and otherwise whatever `gh`
  has active there (no account picker; the Sources sheet says "gh auth switch") ([Board](docs/board.md)).
- **Quiet single-session archive RPC:** a new additive oc-plugin method could inspect and
  commit a quiet single session under the same archive/admission locks, removing one round trip and
  the duplicate inspection when no confirmation is needed; the app would use it only when the
  inspection requires no confirmation and keep `sessions.archive` for confirmed paths. Not
  implemented: it needs a coordinated plugin, protocol allowlist and app change across the pinned
  dependency.
- **Predictive back (Android):** NSH needs no toggle (the manifest already opts in): the system plays
  back-to-home only while the window holds no Back callback, and the app always held one at the root. Now a task the
  launcher started registers none there, and Back above the root (drawer, sheets, Settings subpages, route
  history) is unchanged ([Android Back](docs/android.md#hardware-back)). Checked on an Android 16 emulator
  with an edge swipe: the Welcome screen (the root with no host) plays the system animation, an `am start -n` start
  still backgrounds with its state, and Settings subpages pop. Open: a thumb gesture on a phone, a real notification
  start, and the root session list with a connected host (headless runs cover it); the app has one activity, so no
  cross-activity animation exists to check.
- **Keyboard dismissal on touch:** the existing release classifier already does it on Android (a flick toward
  older messages dismisses, a slow drag keeps the keyboard); NSH's `keyboardDismissMode` can't express a velocity
  rule, and `on-drag` would dismiss a slow drag too. Kept as is. Open: a thumb's flick on glass (emulator
  measurements used `adb` swipes), and iOS.
- **Android phone checks:** on 2026-12-17 the emulator (API 36, Gboard) passed emoji, Turkish
  letters, autocorrect and the composing-word commit, app switch with a draft, rename, Settings
  and Add host fields, Back through Settings subpages and Settings search, reopening from the
  recents card, and insets in Settings and sheets. Still to confirm on a physical phone: the
  vendor IME with the same inputs, gesture Back, and real cutout insets.
- **Plugin bundle for an AOT OpenCode:** the plugin's in-process code loads from disk interpreted, about 110 ms of
  CPU once per load; one minified bundle would take 45 ms, but the live checkout could no longer be edited in place.
  Not pursued ([why](docs/opencode.md#plugin-code-in-an-aot-opencode)). The plugin's own process
  (`claude-launcher`) is an AOT binary.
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
