# Security

Treat connected clients as operators of the host's OS user. OpenCode owns execution; the
Hoorse daemon provides app admission and a restricted tunnel. Model requests can send prompts,
tool results and files to external services. [Permissions](permissions.md) owns surface authority.

## Network and admission

The daemon defaults to loopback. A network listener requires a password unless you explicitly
set `daemon.allowNetworkWithoutPassword`. Other local users can reach loopback.

A tunnel or reverse proxy in front of a loopback daemon brings in whoever reaches the proxy, as a
network listener would. The same rule covers the names it serves: when `daemon.hostnames` (or
`HOORSE_HOSTNAMES`) is `true` or has an entry that admits a Host the daemon wouldn't accept
without it, a daemon with no password needs `daemon.allowNetworkWithoutPassword`. The daemon
accepts `localhost`, `*.localhost` and every IP address with no entry, so listing one opens
nothing, while `.127.0.0.1` admits `evil.127.0.0.1` and counts. Without a password or the
opt-in the daemon refuses to start, and the desktop runs the same check on config.json and shows
the reason in Settings. A reload that would add such a name is refused while the daemon keeps its
hostnames. Set the opt-in only behind a proxy that authenticates everyone it lets through, such as
Tailscale Serve on your tailnet or Cloudflare Access: anyone who reaches the proxy is the owner.

`hoorse daemon config set` writes config.json, then asks the running daemon to reload it. A
refused reload keeps the daemon's current configuration, the edit stays in config.json, and the
next start refuses it with the same reason. `hoorse daemon status` shows why a stopped daemon's
last start failed.

Each entry in `daemon.hostnames` and `daemon.encryptedHostnames`, and in their environment
forms, is a DNS name or an IP address, with a leading dot to take in its subdomains and an
internationalised name in punycode. The daemon refuses to load an entry with a scheme, port, path,
`*`, brackets or other characters, and names it: no Host matches such an entry, so a tunnel listed
that way would get no encrypted-only rule.

The daemon sees only the names you list. A proxy that rewrites Host to `localhost` or an IP address
passes the default allowlist unlisted, and its requests look local, so give every proxied daemon a
password. A tunnel's names belong in `daemon.encryptedHostnames` too
([encrypted routes](#encrypted-routes)). Passwords are
bcrypt-hashed in config; the per-run local credential is a private file. `hoorse daemon
set-password` takes the new one only on standard input and refuses a terminal, so it is never an
argument that a process list or a shell history keeps. See
`packages/server/src/server/session-admission-auth.ts` and
`packages/protocol/src/daemon-start-check.ts`.

WebSocket clients must send a bounded hello before session data. HTTP uses bearer auth, with
health, preflight and capability downloads handled separately. Password checks have bounded
concurrency and per-peer backoff.

Use Tailscale for remote access, or an [encrypted route](#encrypted-routes) through a
tunnel. Plain WebSocket and HTTP do not encrypt credentials. On a plain route, saved passwords
are sent before the peer reports its identity. Pinning a `serverId` detects
a later identity change; it cannot authenticate an address before a secret is sent. The app
saves each host's password in local application storage, for the address it was entered for.
An address you enter in Add host that reports a saved host's `serverId` moves that host there
and gets only the password you entered for it. Any daemon can report any `serverId`, so an
address you didn't enter never moves one: the app's boot-time probes, such as `localhost:3737`
on a phone, only add new hosts. See [connected hosts](connected-hosts.md#routes).

By decision, Android cloud backup and device-to-device transfer must exclude saved
hosts (including passwords and access headers) and cached chats, but keep preferences and drafts.
Android backup rules exclude files, not keys. Deleting SQLite rows is not enough: database pages
and WAL files can still hold the data. After a restore, pair your hosts again; chats download again.

On iOS, exclude host and chat stores from iCloud Backup, including scoped stores. Apply the
exclusion at launch before opening the stores.

### Cached data

What the device keeps for an offline launch (chat pages, the replica and kept values,
[persisted cache](timeline-sync.md#persisted-cache)) never leaves it and is the host's, so it goes with the host:
removing a host or changing its address, password or `serverId` deletes it, and the saved hosts sweep it at launch.
The data folder (`opencode-tails`) is created for its owner alone (0700). A replica and each kept value carry the
person they were read for. The web shell reads who is signed in from `/trustme/bootstrap.json` before its first
frame; a native app learns it from the first `trustme.people.list` answer. A cache saved for anyone else is removed,
from screen and disk, before another person can see it. Before the host says who is here, a device shows the last
person's: a native app is paired as one person, and an offline web page cannot sign anyone else in.

Host-header checks guard TCP listeners against DNS rebinding. WebSocket origin checks add a
browser boundary; configuring wildcard origins removes that restriction. A page may open a socket
to its own Host, and `localhost`, `127.0.0.1` and `[::1]` on the same port count as one origin.
The Host allowlist accepts `*.localhost` and every `127.x` address, but as origins they are other
sites: another local server can listen on `127.0.0.2` at the daemon's port. Neither check
replaces admission.

### Beta daemon secrets

[Hoorse Beta](../UPDATE.md#hoorse-beta)'s daemon makes its own server ID, e2ee key, local
credential and CLI client ID. When its home has no config.json, its first load copies production's
(`packages/server/src/server/beta-config.ts`): `daemon` becomes `listen: 127.0.0.1:3738` and
nothing else, so no admission hash, tunnel or proxied names, origins, network opt-in or push token
comes across, and no phone or other machine can pair with it. OpenCode stays external with the
native source; an inline OpenCode password or a URL's credentials never come across
([OpenCode](opencode.md#service-hosting)). `hoorse-beta daemon start` launches managed, so the
daemon settings a shell exports stay out too (`packages/server/src/server/config-environment.ts`).

## Encrypted routes

A backup route through a service that terminates TLS, such as a Cloudflare Tunnel, carries the
session in an end-to-end channel between the app and the daemon. The service sees ciphertext,
frame sizes, timing and close codes. The channel is in `packages/client/src/e2ee/`; its file headers record the Apache-2.0 sources it is
adapted from.

- Construction: `Noise_NK_25519_ChaChaPoly_SHA256`, prologue `hoorse-e2ee/1`, on `/ws/e2ee`.
  The client's first binary frame is message 1 (`-> e, es`) and the daemon's is message 2
  (`<- e, ee`), both with empty payloads. Every later frame is one protected record that keeps
  its text or binary kind. There is no other mode and nothing to negotiate.
- The NSH app must use native X25519 and ChaCha20-Poly1305; its vendored client excludes the JS
  noble backend. Run `failedE2eeKnownAnswer` once per run on the first encrypted route. If native
  primitives are missing or the check fails, refuse all encrypted routes on the device without
  fallback. Unencrypted routes don't run the check. Show the fixed `E2eeUnavailableError`
  (`packages/app/src/core/native/e2ee-primitives.ts`) beside affected addresses in Settings and
  as the host's connection error if no other address is left. On a failed check, log one `[e2ee]`
  line with the fixed check name. Keep keys, plaintext and exception text out of both UI and logs.
  The daemon uses `@hoorse/client/e2ee/noble`. All backends must match the RFC 7748 and RFC 8439
  vectors and the channel's handshake and record vectors.
- The client transport opens only after message 2 proves the daemon holds the pinned key, so
  hello and its password travel inside the channel. NK authenticates only the daemon; admission
  still authenticates the client.
- Counters never repeat or wrap. A bad, duplicate, reordered, reflected or truncated record
  closes the socket: the client with 4003 `e2ee_record_rejected`, the daemon with 1011.
- Close frames are not authenticated: anyone on the path can close the socket with any code and
  reason. After open, the client reports a close carrying 4003 or an `e2ee_` reason as 1006, so
  only failures it detected itself carry those reasons. Before open, the daemon refuses a handshake
  made for another key with 1008 `e2ee_handshake_failed`, and the client reports it as 4003
  `e2ee_handshake_failed`. Treat that as a hint: show the key-changed error only after
  reading `e2eePublicKey` over a route that can vouch for it and finding a different key. Never
  change a saved password or pin because of a close.
- The key is X25519 in `$HOORSE_HOME/e2ee-key.json` (mode 0600), created on first start and never
  replaced. `server_info` carries its public half as `e2eePublicKey`. If the file is unusable the
  daemon logs an error and serves no encrypted route; deleting it makes a new key, and every app
  then re-adds its backups.
- Pin the key from `server_info` read over a route no one in between can answer for: Tailscale,
  loopback, TLS or an already pinned encrypted route. Anyone on a LAN can answer a plain
  `ws://` session and plant a key that then outlasts them, so the app adds or re-pins an address
  only after reading the key over a trusted route (`pinningRouteIssue` in
  `packages/app/src/core/hosts/routes.ts`). A key read over the address being added proves
  nothing. Tailscale is
  trusted by its address shape: with Tailscale off on a hostile network, an impostor answering
  that address reports its own key, and if it also holds a `ws://` LAN address being added, the
  check passes and the app pins its key. That session has already handed the impostor the
  password in hello.
- `daemon.encryptedHostnames` (or comma-separated `HOORSE_ENCRYPTED_HOSTNAMES`) lists the Host
  values a tunnel forwards. For those, the daemon accepts only a `/ws/e2ee` upgrade and answers
  plain `/ws` and every HTTP route with 403, so a misconfigured client cannot fall back to
  plaintext. A trailing dot names the same host, and while encrypted hostnames are set, a Host that
  is not one plain hostname is refused too, even with `daemon.hostnames: true`. List each name in
  `daemon.hostnames` too: the Host allowlist runs first. Changes apply on restart, and the daemon
  refuses to start with encrypted hostnames and no password, even with
  `daemon.allowNetworkWithoutPassword`, and `hoorse daemon status` shows the reason.
- HTTP downloads are outside the end-to-end channel, so an encrypted route reads files over the session socket.
- The app saves an address only after checking it ([routes](connected-hosts.md#routes)). A backup
  is encrypted to the pinned key, or an address on the tailnet or this device. An encrypted route
  sends the password only inside the channel, with or without TLS. Without TLS, as on `ws://` to
  the host's LAN address, anyone on the LAN sees the channel's metadata and can refuse or close
  it. On another network the same address reaches no daemon with the key: whoever holds it gets
  only the upgrade request and the first handshake message, which carry no secret, and the
  handshake fails. A plain Tailscale backup sends the password in hello with nothing but the
  tailnet vouching for the daemon, as a Tailscale primary does. The Access token travels in the
  upgrade request, before the handshake, so the TLS peer (Cloudflare) reads it and TLS keeps it
  from anyone else; a `ws://` address can't carry one. The token is stored with the passwords,
  never in the host registry, and Settings never shows it again.
- A tunnel such as cloudflared connects from loopback, so its clients share one peer address in
  the password backoff. Cloudflare Access decides who reaches the daemon at all; it is not part
  of the channel.

## OpenCode tunnel

Unknown native routes are denied before OpenCode is called. The tunnel checks permissions,
folder/query/body scope and a UI-only plugin-method registry. Internal plugin RPCs stay outside
that registry. Raw metadata mutation, credential export, secret config and native
terminal routes (including plain `pty.*`) are refused; Hoorse has no terminals.

Native file reads require an existing absolute normalized folder and a confined path,
including resolved symlinks. `location.get` alone also takes `~` and `~/path`, which the daemon
expands against its own home before the folder checks, the hidden-folder scope and the forward
(Add project sends the path as typed). The tunnel must block private names such as `service.json` (the
OpenCode service registration), `opencode.db` and its WAL/SHM files, `opencode.json[c]` and
`auth.json`, plus OpenCode state, `~/.hoorse`, the beta's
`~/.hoorse-beta`, `HOORSE_HOME` and configured protected roots. Session and VCS diffs blank
private patches. See `packages/server/src/opencode/policy.ts`.

A daemon that serves a household (Trustme) also holds every member's connection, its own requests and the tunnel's
calls, to that person's agent folders ([what a member may ask](trustme.md#what-a-member-may-ask)).

OpenCode's stored media route (`GET /api/experimental/media/<hash>`) requires `session.read`, and the
daemon forwards only a 64-digit lowercase hex hash, so the path can't name anything else. A reply over
8 MiB is refused. The route is not tied to a session: whoever may call it reads any stored file whose
hash they know. The hash is the SHA-256 of the file's bytes, so it can't be guessed, but someone who
already has the same bytes can learn that the host stores them. A Trustme member may call it.

These exclusions apply to the OpenCode tunnel. The retained daemon file service has its own
cwd/path confinement and saves no edits to files in a folder. A caller can select a cwd the daemon
user can read. Do not treat either service as a per-session filesystem sandbox or claim the
tunnel's filters protect every file API.

## Desktop file bridge

For every Open in default app call, the bridge (`packages/app/src/app/desktop/files.ts`) must
recheck the requested host ID against the running local daemon. A `serverId` is a claim: a daemon
can report another host's ID. Resolve symlinks and require a regular target with no execute bits
and an allow-listed text, code, config, document or media extension. The symlink's own mode does
not count. Refuse executables, launchers, installers and unlisted extensions, including documents
that exFAT or SMB exposes with execute bits (for example, mode `0777`). On refusal, use Reveal in
Finder. Finder and local editor actions are gated in the UI; do not rely on that gate as an
independent host-ID check.

Start editors from an argument array, without a shell. For a local launch, try the CLI on `PATH`,
then the app bundle's CLI; fall through only when a command is missing. If neither CLI exists,
try LaunchServices before reporting the editor as not installed. LaunchServices opens the path
without preserving a requested line number.

For a remote saved host, the SSH address is the hostname of its first non-loopback saved address.
Zed opens the remote folder and jumps to a file and line over `ssh://`. It uses your own `ssh`, so
set the user, key or port in `~/.ssh/config`. Zed may install its server on first connection and
prompt for host keys or passwords in its own window.

The bridge accepts only a hostname or IPv4 address of letters, digits, `.`
and `-` that starts with a letter or digit. It refuses an address that an editor's SSH remote parser would decode as
hex-encoded JSON, the form that carries its own user, port and host name and passes the port to a
shell, so Zed connects to the plain host and ssh can't read the host as an option. Paths
must be absolute, without `~`, `.`, `..`, empty segments, control characters or `:`, which Zed reads
as a line number. The bridge doesn't check those paths on this Mac: they name the
other host's files. Zed reads the URL's path decoded once, so each segment is percent-encoded: a
`#`, `?` or `%` in a folder name would otherwise end or change the path. The address is a UI claim,
like the host ID, so a caller of the bridge can point an editor at any address the user's SSH setup
will accept.

Prefer the CLI for remote launches. If an editor URL fallback is available, use it only when no
CLI exists and apply the same host and path validation, per-segment encoding and no-shell rule.

LaunchServices opens the resolved pathname with the user's macOS associations, which can change
independently of the allow-list. It can resolve the path again after validation, so a concurrent
writer could replace the target in that window. We accept this race: the checks guard against
opening files already written to the workspace, and processes already running as the local user
are outside this boundary.

## Tickets and output

File-download tokens are one-shot capabilities with an expiry and bound file identity.
Serve from the validated file descriptor: checking a path then reopening it admits a symlink
swap. See `packages/server/src/server/file-download/token-store.ts` and
`packages/server/src/server/bootstrap.ts`.

oc-plugin reads OpenDesign's account API with the control key in `~/.amr/config.json` and sends
it to that one host only; the daemon reads the file only to name the account in its usage cache.
Nothing of the key reaches the app, the cache or the log
([accounts](accounts.md#opendesign)).

A native OpenCode password grants full service access. Same-user processes and hostile same-user
plugins are outside this boundary; see [accounts](accounts.md) for credential storage. Only managed hosting passes the native password
through the server environment; hoorse-oc-plugin (oc-plugin) removes it at load. External hosting resolves
the private native credential source without copying it into the dotfiles-managed daemon config; see
[service hosting](opencode.md#service-hosting).

Treat session text, repository files and rendered previews as untrusted
content. Link/image handling belongs to [the renderer](markdown-renderer.md#links-and-images).
