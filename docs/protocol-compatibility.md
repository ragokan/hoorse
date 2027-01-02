# Protocol compatibility

An app and a daemon connect only when both are the same Hoorse release. The daemon refuses another
release's hello once the peer is admitted (`hello.rejected` with `incompatible_protocol` and its
`version`), and the app checks `server_info` too, because an older daemon can't know to refuse it.
So the wire between them has no shims: change the schema, the daemon, the client and the app
together, and delete what nothing sends.

A release number stands for one wire. A Beta built before its train's
[stamp commit](../UPDATE.md#hoorse-beta) still carries the previous number, so it connects to that
release's daemons even where the wire differs. Stamp the new number before such a build reaches a device.

## What must keep working across releases

- `hello`, `server_info`, `hello.rejected` and the close codes are how two releases find out that
  they differ. Add only optional fields; never remove or narrow one. A hello that fails validation
  closes the socket. Keep unknown keys when decoding `server_info`.
- The CLI is exempt from the release check: `daemon restart` from a newly installed binary is how an
  older daemon is replaced. Keep its status, restart and config-reload requests working against the
  previous release.
- Saved data outlives app builds: saved hosts and passwords, preferences, stored pages. Preference
  writes keep the fields a build does not understand. When a stored page's shape or attachment
  representation changes, bump its format (`TAIL_FORMAT` in
  `packages/app/src/core/cache/tail-store.ts`).
- OpenCode has its own [version rule](opencode.md#version-rule). Don't pin the installed runtime or add
  Hoorse feature gates around drift. Native response-shape headers keep their upstream meaning.
- oc-plugin is deployed on its own, so a host's plugin can be older or newer than its daemon.

Follow [schema purity](protocol-validation.md#schema-purity) and [RPC names](#rpc-names). A request the
daemon no longer takes fails validation like any unknown one and gets `unknown_schema`; the socket
stays open.

### Unsupported plugin methods

The daemon allowlists the plugin methods it forwards (`packages/protocol/src/opencode-rpc-methods.ts`).
A method off the list gets the `not_allowed` bridge refusal and the connection keeps serving. When you
remove methods or events, deploy the daemon that stops relying on them before the plugin that drops them.

The plugin's RPC route answers a method it does not know with HTTP 400,
`{ _tag: "RpcError", type: "rpc.method_not_found", message: "Unknown RPC method: opencode-improved.<method>" }`.
The app classifies that shape (and the shorter "Method not found: <method>") once in
`OpenCodeApi.rpc` as `UnsupportedPluginMethodError` (code `method_not_found`) and remembers the
refused method for that host connection, so a repeated read costs no request. Every surface shows its
message, "Update Hoorse on this host to use this feature."; none has a state of its own for it. New
RPCs need no per-feature capability flag.

## Wire behaviour

### Pins and Done

The app reads both with `marks.snapshot` and changes them with `marks.apply`. A local daemon answers the
snapshot by opening the registration's SQLite sidecar read-only, so an acknowledged write shows even
before its event; remote or unbound services go through the plugin RPC. Each `marks.changed` event
carries a revision in its database's epoch: read a snapshot again after a reset or a gap. A Move never
falls back to Pin.

### Context usage

The composer's meter reads `GET /api/experimental/session/{id}/context/usage` (OpenCode 2.6.0 and later).
Only `window` is used, but the route can't leave the rest out, so the app asks for `topItems=1`. The
allowlist forwards that key and not `includeText`, which adds verbatim prompt text. The app reads on
session open and on the events that change the window; it never polls.

### Native envelopes and errors

Native OpenCode JSON and event types pass through the Hoorse envelopes; don't translate them into a
daemon session schema. The envelope keeps a native HTTP failure (`error: null`) apart from a bridge
failure (`status: 0`). Native responses are limited to 8 MiB: page larger reads or use byte ranges.

`location_not_ready` is folder activation, not a host outage: keep the read backoff and don't group it
into an `opencode_unavailable` incident. A send refused with `session_archived` is not retried: keep the
draft for the user to send after unarchiving ([History](history.md#archived-sessions)).

The app sends `if-none-match` on the large `POST /api/rpc/…` reads it keeps (`REVALIDATED_RPCS` in
`packages/app/src/core/api.ts`) and gets a 304 while the daemon's `etag` matches. Kept answers follow the
host's person and clear rules.

For Bulk Archive, count and submit each covered session once from the host's inspection, and don't submit
if it reports effects or unchecked scope that the confirmation does not show.

### Prompt size and tool images

Prompt attachments share 4 MiB, because events inline their base64 even after an upload by host URI.
Prompt text and encoded attachments share 7 MiB, which leaves room for event metadata in 8 MiB frames.
Raising the file-upload limit does not raise prompt capacity.

With OpenCode's `media_blob` on ([setting](opencode.md#stored-media)), a read that sends
`x-opencode-capabilities: experimental-media-uri` gets `media:<hash>` in place of stored bytes, in tool
results and prompt files. Live events, prompt answers, text and folder attachments and reads without the
header stay inline, so readers take both shapes. The app sends the header on message reads only: Queue
first copies the bytes it already holds from an inbox read before it cancels anything.

A committed revert and a cancelled queued prompt delete media that nothing else holds. Fetch
(`GET /api/experimental/media/<hash>`) before cutting, and send a `media:` ref again before cancelling
its owner.

## Recovery

A connection owns one subscription, and its demand has three tiers: host discovery, selected folders (at
most eight) and selected sessions (at most 32); a form's answers travel only in the last. The event sets and the replay log (`ReplayLog`) are in
`packages/server/src/opencode/events.ts`.

Native SSE has no replay cursor, so the daemon keeps its own, bounded, per upstream connection: an
OpenCode restart, an upstream reconnect and a daemon restart all end replay. A subscribe that resumes
from a covered cursor gets `replayed: true` and exactly the missed events; otherwise repair from
snapshots ([timeline sync](timeline-sync.md#resuming-after-a-disconnect)). Resume only demand your
replica already covers, and widen a live one with `replayDemand`, so added sessions don't get half a
history.

Each subscription also has a delivery epoch. A gap replaces it: drop older delivery events and reconcile
snapshots. A queue overflow does not end the shared replay epoch. While OpenCode is unreachable, state is
unknown: repair after it returns.

Job records can carry commands or paths, so `experimental.job.updated` is session content only. Host
discovery gets an empty `hoorse.background-shells.changed` instead. With full Code Mode, OpenCode updates
a job for every Code Mode call, so the daemon forwards only changes to the running background list.

A lost connection or a cancel does not prove a mutation failed. Reuse native prompt input IDs and plugin
operation receipts, and inspect the destination before repeating an ambiguous operation.

## RPC names

Use the admitted OpenCode call tunnel for native APIs and oc-plugin RPCs (ID `opencode-improved`): a new
session or settings feature does not need another daemon RPC. Native paths, event names and plugin method
names keep their upstream spelling ([architecture](architecture.md)).

Name new Hoorse WebSocket RPCs with dots: a domain, an operation, and `.request` / `.response`, as in
`opencode.call.request`. Replies are mapped in `packages/protocol/src/replies.ts`; document any other
delivery shape beside its schema. Flat names such as `file_explorer_request` remain; add no more.
Requests keep parameters and `requestId` at the top level, responses keep `requestId` and a `payload`,
and a cancel has its own `requestId` and names the original call in `target`.

`machine.list.request`, `machine.remote.snapshot.request` and `machine.icon.request` require
`daemon.read` ([machine](machine.md#wire)). Snapshots expose process names and bounded aggregates, not
executable paths, arguments or environment. Request icons by hash from the latest snapshot, never by path;
a null PNG is retryable, so refresh the snapshot instead of caching the miss.

`usage.opendesign.get.request` (`daemon.read`) makes the OpenDesign account API call in the daemon,
so the key stays on the host and only credits and reset times travel. The app shows no card if the
host has no account or no read has succeeded; a refusal counts as a failed read. See
[accounts](accounts.md#opendesign).

Git uses `git.*.request` / `git.*.response` (`packages/protocol/src/git.ts`): reads require `files.read`,
mutations `files.write`. An expected git refusal is the reply's `error` field, not a transport failure.
