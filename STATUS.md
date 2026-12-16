# Status

Read this for the release state and next work. [MEMORY.md](MEMORY.md) owns working agreements;
[UPDATE.md](UPDATE.md) owns release procedures. Rewrite changed sections when work lands; git
history keeps earlier states.

## 0.1.0 (unreleased)

Hoorse 0.1.0 is the first release: the app, the daemon, the CLI and Hoorse Beta
([changelog](CHANGELOG.md)). Nothing is published or released from this repository.

| Part                  | State                                                                                                                                                                                                                                      |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Version               | `0.1.0` in every `package.json` and in `packages/app/nsh.json`; app build `101000999`, beta builds `1010000NN`                                                                                                                             |
| Git (wp/git-features) | Daemon `git.*` RPCs, client, HostTransport and fixtures landed (commit `Daemon git RPCs`): status/diff/branches/commits/commitDiff/stage/unstage/discard/commit/checkout/stash/sync, with e2e + wire tests; Changes panel UI not built yet |
| NSH                   | Nightly `ec27ee3`, pinned in `packages/app/nsh.lock` ([app guide](packages/app/AGENTS.md#nsh-version))                                                                                                                                     |
| OpenCode              | V2, at the version in [`packages/protocol/src/opencode-version.ts`](packages/protocol/src/opencode-version.ts); installed separately                                                                                                       |
| Bun                   | `scripts/bun-version.txt`                                                                                                                                                                                                                  |
| CI                    | GitHub-hosted: scrub guard, then the oc-plugin and app jobs once cc-proxy is readable; the root jobs run in the local gate ([testing](docs/testing.md#ci))                                                                                 |
| NSH issues in flight  | [docs/nsh-upstream-issues.md](docs/nsh-upstream-issues.md)                                                                                                                                                                                 |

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
