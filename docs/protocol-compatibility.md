# Protocol compatibility

Hoorse uses the native OpenCode session contract. The compatibility baseline is Hoorse 0.1.0
(the NSH app); other apps and daemons and legacy agent data are unsupported. Keep the Hoorse wire additive so app and daemon releases can drift by one release.
The hello check requires protocol version 2 or later.

## Wire changes stay additive

- Make new fields optional. Check the receiving release's strict objects and tagged unions:
  an unfamiliar field or union branch can reject the entire message.
- Do not remove fields, require optional fields or narrow types within a release.
- If an old daemon ignoring a field changes the operation's meaning, use a new request name.
  Refuse an unknown operation; never retry it through a weaker path. The daemon's `unknown_schema`
  refusal cannot tell which side is older, so it reports a version mismatch and does not blame a side.
- Introduce a reader before sending a new incompatible frame or message form. Raise the minimum
  handshake version when a change requires rejecting an older peer.
- Follow [schema purity](protocol-validation.md#schema-purity) and [RPC names](#rpc-names).

### Pins and Done

An updated app reads Pins and Done together with `marks.snapshot` and uses `marks.apply`
for Pin, Unpin, Move and Mark as done. The daemon can answer the snapshot directly from the
local OpenCode registration's SQLite sidecar. It opens the file read-only, so the next
snapshot sees an acknowledged write even if its event has not arrived. Remote or unbound
services use the authenticated OpenCode RPC. Each `rpc.opencode-improved.marks.changed` discovery event
carries a row and a revision in its database's epoch. Read a snapshot again after a reset or
a revision gap. A cold app with the host unreachable has no marks yet. While reconnecting,
the app keeps the last pins in memory.

A Move changes the non-negative rank of an existing pin. It never falls back to Pin.
Older hosts lack the snapshot RPC; their session catalog still loads. An old app's
`sessions.pins.*` and `sessions.done.*` requests get the explicit refusal below.

### Context usage

The composer's meter reads `GET /api/experimental/session/{id}/context/usage` (OpenCode 2.6.0 and later) for its `window`:
`measured` (the newest step's prompt), `limit` and `compactionTrigger`. The route's other fields (cache, buckets, 200 steps, the
prompt's parts) are not used and cannot be left out, so the app asks for `topItems=1`; the allowlist forwards that key and not
`includeText`, which adds verbatim prompt text. The app reads once when a session opens, again when a turn or a compaction ends, the
model changes or a rewind moves, and between reads takes a step's own prompt from `session.step.ended`; it never polls. A host
answering 404 (OpenCode before 2.6.0) or a daemon that refuses the route as `not_allowed` is asked once per session: the meter then
sums the transcript's last usage against the model's `limit.context`, and its details show no compaction point.

### Removed requests

List retired requests in `packages/server/src/server/retired-requests.ts`. For listed requests,
the daemon returns `rpc_error` code `unsupported` with a message naming the change and keeps the
socket open. The app shows the message instead of a version mismatch. A removed variant of a kept
request, such as `fs.entry.create.request` for a file, refuses in its handler with the same code.

`azure.costs.get.request` and its response (the Azure usage costs the daemon read from a usage proxy)
are removed this way. A newer app never sends the request, so an older daemon is not asked. An older
app against a newer daemon gets `unsupported` ("Hoorse no longer reads Azure usage costs. Update the
app.") and the socket stays open. That app's read fails like any refused usage read: its Usage card
shows nothing or its last figure, and the other sources and the connection are unaffected. A usage pin
saved for Azure no longer matches the pin schema and is dropped when the preferences load.

The removals `shutdown_server_request` and `session.events.set_subscription.request` are
exceptions: they get `unknown_schema` and the daemon keeps running. Their `shutdown_requested`
and `daemon_config_changed` statuses were also retired.

The daemon's plugin RPC allowlist (`packages/protocol/src/opencode-rpc-methods.ts`) drifts the
same way: keep a method while the previous app still calls it and the pinned plugin answers it. A
call to a method that left the allowlist gets the ordinary `not_allowed` bridge refusal ("Plugin
method is not allowlisted") and the connection keeps serving. For coordinated removals, deploy the
daemon that stops relying on the plugin methods or events before deploying the plugin that drops them.

The plugin's own RPC route answers a method it does not know with HTTP 400,
`{ _tag: "RpcError", type: "rpc.method_not_found", message: "Unknown RPC method: opencode-improved.<method>" }`.
The app classifies that shape (and the shorter "Method not found: <method>") once in
`OpenCodeApi.rpc` as `UnsupportedPluginMethodError` (code `method_not_found`) and remembers the
refused method for that host connection, forgetting it on reconnect. Surfaces keep their existing
state instead of showing the error: the composer's `#` list says "Update Hoorse on this host to search
issues", `projects.hidden.list` falls back to no hidden projects, and mutations show the plain update
message. New RPCs need no per-feature capability flag.

The native allowlist drifts the same way: an app that edits an automation (`experimental.automation.update`) against a
daemon from before 0.1.0 gets the ordinary `not_allowed` refusal. The form shows it and stays open. A project's name and
icon go through OpenCode's own `PATCH /api/project/{projectID}` (`projects.update` left the plugin in 0.1.5), so an app
and a daemon on either side of 0.1.5 refuse that edit with `not_allowed`.

### Native envelopes and errors

Native OpenCode JSON and event types pass through the Hoorse envelopes. Do not translate them
into a second daemon session schema. The envelope distinguishes a native HTTP failure from a
bridge failure: native status/body with `error: null`, or `status: 0` with a bridge error.
Bytes use the tagged base64 body. Native responses are limited to 8 MiB; page larger reads or
use byte ranges where the native route supports them. See
`packages/protocol/src/opencode/index.ts` and `packages/server/src/opencode/response.ts`.

Bridge error codes stay strings. An app that does not know a code accepts it as a generic error and
keeps its transient read retries, so a new code needs no new frame or handshake.
`location_not_ready` is transient folder activation, not a host outage; preserve read backoff and
temporarily-unavailable labels without grouping it into an `opencode_unavailable` incident.
`invalid_diff`, `session_folder_unknown` and `delete_unconfirmed` keep their scoped failure
messages. The composer is read-only for an archived session ([History](history.md#archived-sessions)).
If a send is refused with `session_archived`, do not retry automatically; keep the draft for the user
to send after unarchiving.

A POST `/api/rpc/…` call that carries `if-none-match` gets the daemon's own `etag` (a hash of the JSON it sends,
after its projections and the scope's filter) and, while the tag still matches, a 304 with an empty body. The app sends
it only for the large reads it keeps (`REVALIDATED_RPCS` in `packages/app/src/core/api.ts`) and keeps an answer only
when it came tagged, so an older daemon, which forwards the header to OpenCode and answers in full, costs nothing. Keep
the kept answers in the host's kept values: they must follow the same person and clear rules.

For Bulk Archive, use the host's inspection to count and submit each covered session once. Do not
submit if the inspection reports effects or unchecked scope that the confirmation does not show.

### Prompt size and tool images

Prompt attachments share a 4 MiB budget because events inline their base64 even after uploads by
host URI. Prompt text and encoded attachments share a 7 MiB budget to leave room for event metadata
inside 8 MiB frames. The shared file-upload limit is separate; raising it does not raise prompt
capacity.

Message and inbox reads can return `media:<hash>` for stored attachments. Fetch the original with
`GET /api/experimental/media/<hash>` under `session.read`, just like the message. Keep the `media:`
file ref when resending a queued prompt: OpenCode accepts it and retains the image. Readers must
also handle inline bytes when the service does not return refs.

Tool image tiles use the original media. The daemon no longer advertises previews or
accepts their route. Older apps that depend on the preview flag omit the galleries against this daemon.

## Recovery

Demand has three tiers: host discovery, selected-folder catalogs and selected-session content.
One connection owns one subscription; the SDK unions its listeners. The union may select at
most eight folders and 32 sessions. Form replies omit answers outside the selected-session tier.
The event sets live in `packages/server/src/opencode/events.ts`. A folder-scoped
`rpc.opencode-improved.*` event reaches subscriptions for that folder. The retired
`usage.codex.changed`, `accounts.changed` and `sign_in.changed` events do not fan out to host discovery.

Native SSE has no replay cursor, so the daemon keeps its own: up to 2,048 events within 8 MiB
of the shared stream, numbered from 1 within an epoch. Every connection to OpenCode's
`/api/event` starts a new epoch, so an OpenCode restart, an upstream reconnect and a daemon
restart all end replay. An event message carries the `cursor` it brings its subscription to.
A subscribe that sends `resume` with its last cursor gets `replayed: true` and exactly the
missed events, filtered by its demand, when the suffix covers that cursor and delivery fits
the subscription's queue. Otherwise it gets `replayed: false` and must repair from snapshots.
A subscribe may also send `replayDemand`, within its demand: the replay is filtered by it and the
request's own demand goes live from the response. A live widening uses it so the sessions it adds get
no half of a history. Send it only after a response said `replaysDemand: true`: a daemon that ignores
it would replay the widened demand. The response also says `replayedEvents`, how many events follow
as the replay; none means the stream is current at the response's `stream.cursor`. See [timeline sync](timeline-sync.md#changing-demand-on-a-live-stream).
An event too large to retain breaks replay coverage across that event. Successful nonempty
subscribe responses and gaps carry `{ cursor, startedAt, serverTime }` for snapshot repair.

`experimental.job.updated` is session content, scoped by its native session ID.
Job records can carry commands or paths; don't forward them to folder or host discovery.
Host discovery instead carries empty `hoorse.background-shells.changed` invalidations from
native job updates that change the running job list, with session-execution and synthetic
shell-inbox events as fallbacks; shell lifecycle and tool events no longer invalidate.
The name predates the other job kinds. OpenCode updates a job when it starts in the background and when
any job ends, foreground ones included: with full Code Mode, every Code Mode call. The list holds
background jobs only, so the daemon skips the end of a job its stream never saw running, unless the
job started before the stream did ([events.ts](../packages/server/src/opencode/events.ts)). The app
reconciles its shared running-job inventory after these events and observation gaps. If a daemon
invalidates only shell jobs, Waiting can miss changes to other job kinds until the next gap.

Each subscription also has a delivery epoch, separate from the replay cursor's epoch. Any gap
replaces that delivery epoch: discard older delivery events and reconcile snapshots for current
demand. A queue overflow does not end the shared replay epoch. OpenCode unreachable leaves
state unknown; wait for reconnection before repairing. Permission changes require fresh demand.
See `packages/client/src/opencode/tunnel.ts` and
`packages/server/src/opencode/events.ts` (`ReplayLog`). Resume only demand already covered by your replica;
the app's rules are in
[timeline sync](timeline-sync.md#resuming-after-a-disconnect).

Connection loss or cancellation does not prove a mutation failed. Reuse native prompt input
IDs and plugin operation receipts where supported. Inspect the destination before repeating
an operation with an ambiguous result.

## Runtime and saved data

OpenCode's installed version has its own [version rule](opencode.md#version-rule); this is
independent of the Hoorse handshake. Do not pin the installed runtime or add Hoorse feature
gates to work around drift. Native OpenCode response-shape headers keep their upstream meaning.

Keep saved host connections and passwords. Session caches and drafts use the native OpenCode
session contract; do not add readers for legacy agent records. Stored pages outlive app builds:
bump the affected format when their shape or attachment representation changes. For the NSH tail
store, bump `TAIL_FORMAT` in `packages/app/src/core/cache/tail-store.ts`. Drop saved Codex pins on
read. Preference changes must preserve fields a build does not understand. No legacy RPC paths,
capability fallbacks or `COMPAT(` backlog belong in the system.

Keep unknown keys when decoding `server_info`. The decoder tolerates the retired `tunnel.manage`
and `access.manage` names, but the daemon does not grant them and neither authorizes any operation.
Hoorse exposes no interactive terminal surface or terminal grants.

`server_info.e2eePublicKey` is optional. Offer an encrypted backup only when the daemon reports
it. An unserved `/ws/e2ee` route is unreachable, not a key failure. See
[encrypted routes](security.md#encrypted-routes).

`server_info.deleteMovesToTrash` is optional: Files' Delete shows the Trash wording only when the daemon
reports true, and an older daemon that omits it gets the permanent wording.

`hello.clientInfo` and `hello.check` are optional. The app subscribes to `daemon.clients.*`
without asking first, and Devices shows a daemon's refusal.
`hello.clientInfo`'s fields are bounded strings, not enums, because a hello that fails validation
closes the socket. A repeat subscribe on one socket replaces the earlier one, so `DaemonClient`
shares one reference-counted subscription between its callers.
See [connected clients](permissions.md#connected-clients).

## RPC names

Use the admitted OpenCode call tunnel for native APIs and oc-plugin RPCs (ID `opencode-improved`): a new session or
settings feature does not need another daemon RPC. Native paths, event names and plugin method
names keep their upstream spelling; this rule covers the surrounding Hoorse frames. Read
[architecture](architecture.md) for ownership.

Name new Hoorse WebSocket RPCs with dots: a domain, an operation, and `.request` / `.response`
for a correlated pair, as in `opencode.call.request` and `opencode.call.response`;
`opencode.call.cancel.request` adds a nested operation (`packages/protocol/src/opencode/index.ts`).
Use the same prefix for a request and its terminal response; the shared reply map is
`packages/protocol/src/replies.ts`. Document an exception beside its schema when a request has
another delivery shape. Unsolicited events, such as `opencode.event`, need no invented pair.
Retained flat names such as `file_explorer_request` still exist; do not add more.

Requests keep parameters and `requestId` at the top level. Responses keep `requestId` and result
fields under `payload`. A cancellation request has its own `requestId` and names the original call
in `target`; cancelling it does not replace the original call's response. Keep both correlations
(`packages/protocol/src/opencode/index.ts`).

The Macs a daemon reads over SSH have their own requests, `machine.list.request` and
`machine.remote.snapshot.request`: a daemon could ignore a new field on `machine.snapshot.request`
and answer with its own Mac. These requests and `machine.icon.request` require `daemon.read`.
Snapshots expose public process names and bounded aggregates, not executable paths, arguments or
environment variables. Request icons by hash from that connection's latest snapshot, never by path.
No key means no supported icon in that snapshot. A null PNG, optionally marked `retryable: true`,
can mean a stale key, a busy converter or a failed conversion: refresh the snapshot before retrying
rather than caching the miss. If a host does not recognize a snapshot RPC, keep the connection open
and prompt for a host update. See [machine](machine.md#wire).

`usage.opendesign.get.request` (`daemon.read`) makes the OpenDesign account API call in the daemon,
so the key stays on the host and only credits and reset times travel. The app shows no card if the
host has no account or no read has succeeded; a refusal counts as a failed read. See
[accounts](accounts.md#opendesign).

Git reads and actions use the daemon's `git.*.request` / `git.*.response` pair
(`packages/protocol/src/git.ts`): reads (`git.status`, `git.diff`, `git.branches`, `git.commits`,
`git.commitDiff`) require `files.read`, mutations (`git.stage`, `git.unstage`, `git.discard`,
`git.commit`, `git.branch.checkout`, `git.stash`, `git.sync`) require `files.write`. Expected
git refusals are the reply's `error` field, so they never look like a transport failure. Native
`vcs.*` stays the composer/sidebar read path.
