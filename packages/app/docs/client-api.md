# Daemon client API: wire facts

NSH opens one daemon WebSocket per host through `DaemonClient` in `packages/app/src/core/client`. The app uses the workspace `packages/client` and `packages/protocol`. After `hello`, `opencode.call` carries native OpenCode HTTP routes and plugin RPCs, `opencode.events` carries live events, and file bytes use binary frames on the same socket. The app never talks to OpenCode's HTTP port directly.

This file keeps only what the code does not show. The data layer is in `packages/app/src/core/README.md`; wire schemas are in `packages/protocol`. Comments in `packages/app/src/core` cite the section numbers below, so the numbers are stable and have gaps.

## 2. Connecting to the local daemon

### 2.1 Endpoint discovery

Order: `~/.hoorse/hoorse.pid` (JSON with `listen`, `serverId`, `pid`, `startedAt`; `pid` must be alive), then `daemon.listen` in `~/.hoorse/config.json` (`auto:3737` means `127.0.0.1:3737`), then `127.0.0.1:3737` (`DEFAULT_DAEMON_PORT`, `packages/protocol/src/daemon-endpoints.ts`). The implementation is `packages/app/src/core/hosts/discovery.ts`.

NSH local discovery uses TCP and ignores Unix-socket listeners. The default endpoint is `ws://127.0.0.1:3737/ws`. Send the local credential only to the matching local daemon; `readLocalCredentialForTarget` in `packages/server/src/server/local-credential.ts` checks the pid-lock target.

### 2.2 Upgrade checks

A local upgrade requires no custom headers or subprotocol; an optional `hoorse.bearer.*` subprotocol is echoed. `Host` must be allowed (`localhost` and `127.0.0.1` by default). `Origin` may be absent; the NSH transport sends none. If sent, it must be same-origin loopback, in `cors.allowedOrigins`, or a fixed origin such as `http://localhost:3737` or `http://127.0.0.1:3737`. The old `hoorse://app` desktop origin is no longer built in.

### 2.3 Hello and auth

`DaemonClient` sends `hello` with `protocolVersion: 2`. The daemon closes on a missing hello after 15 s (4001), an invalid hello (4002), or an app of another release (`incompatible_protocol`, 4003). Password admission failure yields `hello.rejected` with `password_required` or `incorrect_password` (4401). See `docs/protocol-compatibility.md` before changing the wire contract.

- `~/.hoorse/local-credential` (a base64url token plus a newline, mode 0600) rotates on every daemon start. Read and trim it on each connection attempt. Always send it to the matching local daemon, even before the user sets a password; never send it to a remote host.
- At hello admission, a daemon without a configured password admits the client as owner. With a password, it accepts the local credential or the correct password (`packages/server/src/server/session-admission-auth.ts`). Use a password for a remote daemon that requires one.
- The client becomes connected on `server_info`, not on socket open. Its `permissions` govern UI actions: the route and plugin RPC tables declare what each action needs. When advertised, `toolImagePreviews` is a feature indicator, not a permission.

### 2.4 clientId and serverId

- Persist a distinct `clientId` for each concurrently open `DaemonClient` and reuse it across reconnects. The server keys sessions by (principal, `clientId`); reconnecting with the same pair within the 90 s grace period resumes the server-side session.
- For local discovery, pin the pid-lock `serverId` with `client.expectServerId(serverId)`. The client checks it against `server_info` and rejects a different daemon on the same port (1008).

## 4. The OpenCode tunnel (`client.opencode`)

### 4.1 `opencode.call`

- The daemon allows only `openCodeRoutes` and `openCodeRpcMethods`. Native `/api/agent`, `/api/model`, `/api/provider`, `/api/pty*`, `/api/event` and `/api/config` are refused. Use the catalog RPCs for catalogs and `opencode.events` for live events. The tunnel passes `x-opencode-capabilities` for native capability negotiation.
- A call may use only the route's own query keys plus a checked `location[directory]` (`packages/server/src/opencode/policy.ts`). Query values are strings; an array is a repeated key. Bodies for session create, update and prompt are schema-checked.
- Bridge failures reject with `OpenCodeCallError(code, message)`: `not_allowed`, `version_mismatch` (daemon and OpenCode plugin disagree), the client-side `connection_lost` and the others in `packages/protocol/src/opencode/index.ts`. After `connection_lost` a mutation may already have run; reconcile by id (7.4).
- `share: true` lets identical reads in flight share one request. Never set it on mutations.
- Aborting a call sends a best-effort `opencode.call.cancel.request`; it does not prove the operation stopped or rolled back.
- An unknown plugin method returns 400 `rpc.method_not_found` ("Unknown RPC method: opencode-improved.<method>"), which the app maps to `UnsupportedPluginMethodError` and remembers per host connection until it reconnects. Feature-detect it through that error; do not retry through a weaker route. See [protocol compatibility](../../../docs/protocol-compatibility.md#unsupported-plugin-methods).

### 4.2 Plugin RPC routing

`POST /api/rpc/opencode-improved/<method>` sends `{ input }` and returns `{ output }`. The `openCodeRpcMethods` table lists allowed UI methods and permissions. `control` methods omit location; `target` methods pass `location[directory]`.

## 5. Data flows

### 5.1 Projects and folders

Project folders are the canonical directory plus its sandboxes. Fold a worktree into its source project only if exactly one project recorded it and it is not itself a repository project. `projects.hide` hides a project from Hoorse's lists, not its files, sessions or worktrees; `hidden: false` shows it again. `projects.list` rows may carry `temporary: true` (the host's throwaway mark; see [data model](../../../docs/data-model.md#plugin-storage)); an older app ignores it.

### 5.2 Busy, idle and needs input

- Read `GET /api/session/active` (a missing entry means idle) and track `session.execution.*` events. V2 has no `session.status` or `session.idle` events. Re-read the session for `outcome` and `time.idle` after an execution ends. `session.retry.scheduled` is still busy.
- Seed pending input from `sessions.pending.list`. Ask/create events add a request; reply/cancel events settle that request, not the whole session. Reconcile permissions against the daemon after execution ends: OpenCode can drop a request without sending `permission.replied`.
- Group children under `parentID` and roll up their status. Only top-level sessions are unread, when `(time.idle ?? 0) > (time.viewed ?? 0)`. Sidebar priority is `needs_input > failed > usage_limited > running > waiting > attention > idle > done > unknown`.

### 5.3 Live event subscription

`client.opencode.events(demand, listener, { resumable: true })` returns a handle with `update(demand)` and `release()`.

- Demand is `{ discovery, folders, sessions }`: at most 8 folders and 32 sessions (`OPENCODE_DEMAND_LIMITS`, `packages/protocol/src/opencode/index.ts`). `"global"` is never valid.
- On `disconnected`, mark data stale. On `reset`, discard stale state and re-read snapshots; a wire `opencode.events.gap` becomes a `reset`. `resumed` means replay can continue without a fresh snapshot.
- A changed demand union resubscribes and resets every listener unless it is resumable. Use one resumable listener and `update()` it as the user opens sessions.
- The daemon delivers in tiers (`packages/server/src/opencode/events.ts`, `wanted()` / `delivered()`):
  - Only sessions in `sessions` get the full `session.*`, `permission.*` and `form.*` stream, including deltas and tool events.
  - `discovery` and `folders` get the lifecycle subset the sidebar needs. Folder-scoped "global" forms reach the folder tier.
  - Form answers are stripped for non-viewers, and `session.inbox.enqueued` is reduced to identity for discovery.
  - `hoorse.background-shells.changed` carries no data. Re-read the host's running jobs, including shells, Code Mode, subagent launches and media.

Deltas are ephemeral: they are not replayed after `reset`. A text block that started before you subscribed reads `""` until `session.text.ended`, whose text is authoritative, so re-read the message (`GET …/message/{messageID}`) on `reset`.

Making a held part exact means comparing the shown text with the held text, and that scan grows with the reply: every token of a long part would re-read all of it, for every chat kept live. A held part therefore remembers how much of its text the shown part is known to show (`packages/app/src/core/stores/inflight-text.ts`), and a delta skips the scan while the shown text has that length. Whatever writes message rows other than through a routed delta must reset it (`unverifyHeld` in `session-timeline.ts`): a page read and its application, a part's end, a seeded kept page and an older page's prepend. `inflight-verified.test.ts` pins the shapes and the characters scanned per delta.

A mutation's reply can arrive before its event, so dedupe by id.

### 5.4 Message timeline paging

Page `GET /api/session/{id}/message` with a limit of 1–200 and optional `type` filter. To read newest first, start with `order=desc` (for example, limit 20), then follow the returned older-page cursor without sending `order` again: the cursor encodes direction. `GET /api/session/{id}/message/{messageID}` fetches one message. See `docs/timeline-sync.md`.

### 5.5 Send a prompt (text plus attachments)

- The daemon requires a client `id` on every prompt. Use the OpenCode ascending `msg_` generator in `packages/app/src/core/ids.ts`; retry with the same ID to reconcile rather than duplicate.
- `POST /api/session/{id}/prompt` takes `text`, `files` (`{uri, name?, …}`) and `delivery`: `queue`, or `steer` to join the running turn. It returns an inbox item, not a timeline message. Track pending rows by `inboxID`: delivery settles the same row; cancellation removes it.
- Attachments (`packages/app/src/core/model/prompt-files.ts`): inline files ≤256 KiB and images as `data:` URIs; upload larger non-images and use `result.file.path` as a `file:` URI. A directory is `{uri: file://dir, name}`; a line range is `file:…?start=N&end=M`.
- Budget at most 4 MiB of attachments and keep text plus encoded attachments under 7 MiB, counting base64 expansion. Native event frames cap at 8 MiB.

### 5.6 Interrupt a turn

`POST /api/session/{id}/interrupt` stops an execution; aborting a tunnel call does not. Observe `session.execution.interrupted` and reconcile the session outcome.

### 5.7 Permission requests

Decisions are `once`, `always` or `reject`. Read pending input by session, or scope folder-wide reads with `location[directory]`. If another client answers first, a 404/not-found on the reply means already handled; the same rule applies to form replies.

### 5.8 Question forms

Folder-scoped forms can have `sessionID: "global"`. Replies send `{ answer: { [fieldKey]: value } }`. Fields whose `when` is false are neither required nor answerable.

### 5.9 Agents and models

Use the target folder's catalog and default model. Exclude agents marked hidden and models that are disabled or deprecated.

### 5.10 Rename, archive, unarchive, delete

- `PATCH /api/session/{id}` accepts exactly one of `{title}`, `{archived: false}` or `{permissions}`. Archive only through the plugin.
- Run `sessions.inspect_archive` and ask only when the inspection shows running work (or the local-only recovery warning). Only then call `sessions.archive` with the returned `expectedTreeRevision` and the same scope (`"local"` if selected). Unarchive with `sessions.unarchive` or `PATCH {archived: false}`.
- `DELETE /api/session/{id}` can take up to 180 s.

### 5.11 Create a session in a folder

`POST /api/session` requires `location` and refuses `parentID` and `metadata`. Supply the optional client `id` so you can reconcile a lost create reply. Add the new session to event demand after creation.

### 5.12 Files: list and read

Use `client.listDirectory` for listings and the daemon file service for bytes. `client.statPath` says whether a path is a file or a folder without listing or reading it (`statOnly` on `file_explorer_request`): listing is confined to a session's folder, so it is how a link outside one is told apart. Reads stream in 128 KiB binary chunks outside the 8 MiB JSON ceiling; still pass a read limit. Use the expected revision for guarded writes, `observeFile` to watch a file, and `getDirectorySuggestions` for folder picking. Reads need `files.read`; writes need `files.write`. Native `/api/fs/list`, `/api/fs/read/<path>` and `/api/fs/find` also take `location[directory]`.

### 5.13 Git status and diff

NSH reads OpenCode's native `GET /api/vcs`, `/api/vcs/status`, `/api/vcs/diff` and `/api/vcs/branch` in the target folder. See `packages/app/src/core/stores/services.ts`.

## 7. Gotchas

### 7.3 Liveness

`DaemonClient` pings every 10 s with a 15 s timeout and reconnects after two misses; the server lease is 45 s, checked every 10 s. Never block the NSH event loop for more than about 10 s: parse heavy payloads in chunks.

### 7.4 Reconnect

Reconnect backs off and clears its backoff after 30 s of stable connection. Ordinary daemon session RPCs have a 60 s default deadline. On loss, in-flight RPCs reject; the tunnel resubscribes on reconnect. Expect `reset` unless a resumable listener can replay. A lost mutation reply does not mean the mutation failed: re-read by client ID before retrying.

When changing recovery code, test a short disconnect during a live session for resume and a daemon restart for credential rotation and snapshot recovery.

### 7.5 Size limits

The daemon closes with 1009 for a pre-admission frame over 64 KiB or a WebSocket message over 100 MiB. Native response bodies and inline event frames cap at 8 MiB.

### 7.6 Binary frames

The NSH `WebSocket` must deliver binary messages as bytes (`ArrayBuffer`, typed array or `Blob`), never as decoded strings. The wrapper drains above 1 MiB of `bufferedAmount` and times out after a 20 s stall; sockets without `bufferedAmount` do not get that throttling. The default WebSocket factory cannot attach upgrade headers; phone routes that need them use `websocket.connect`.
