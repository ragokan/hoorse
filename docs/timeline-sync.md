# Timeline synchronization

Read the chat from the host's store (`packages/app/src/core/stores`, described in
[src/core](../packages/app/src/core/README.md)); the session screen owns demand and actions. Keep
runtime ownership in [architecture](architecture.md) and transport epochs in
[protocol compatibility](protocol-compatibility.md#recovery).

## Snapshot recovery

Treat text, reasoning and tool-input events as deltas. Appending a full snapshot as another delta
duplicates content.

RPC replies can overtake the daemon's event batches. A published snapshot can already contain a
message or part whose start event arrives later, so recover privately again before applying that
overlapping prefix to the native reducers.

Keep a replacement snapshot private until its selected resources have synchronized. Events can
arrive during native asynchronous reads, including their store writes. A resource dirtied during
that interval must be read again before publication; retry the affected resource rather than
restarting cold catalog reads for every text delta. Running-tool progress replaces transient
metadata and does not invalidate a native message page or postpone a retry: carry the latest
progress for each tool across overlapping attempts, apply it only after accepting the page, and
drop it when a terminal tool event supersedes it. Structural changes still invalidate the read.

Retained text does not prove that the host is current or idle. Read synchronization state and
session status from their own sources. A reconnect resumes from the daemon's replay when it can
and reconciles native snapshots when it can't; see
[resuming after a disconnect](#resuming-after-a-disconnect).

OpenCode also emits session interruptions with reason `shutdown` after a denied permission or
dismissed question. Use stream lifecycle signals for host connectivity; that session reason does
not establish service loss.

OpenCode records no idle for a turn a shutdown or a crash cut, so its messages read open for good.
The timeline ends such a turn itself (`closeTurn`): it projects a closing record, so the running
sign goes and its tool calls read as canceled. It does so from a `shutdown` interruption to the next
`session.execution.started` (`SessionTimeline.stalled`), or once `session.active`, read on this
connection, does not list the chat (`HostStore.notRunning`). Offline, or before that read, the turn
stays as the messages say. So does one whose newest message is a prompt still waiting for delivery:
the run starts a moment after OpenCode takes the prompt.

The closing record is only for a run whose end nobody will report. Once the stream has reported a
chat's start or end, the active set alone doesn't end its turn until `session.active` is asked again:
the host drops the chat from that set before the timeline applies the `idle` record, so ending it there
would draw every normal turn as interrupted, then draw it again. A `shutdown` interruption doesn't
count, since no record follows it.

OpenCode drops changed-file metadata from its step-ended reducer. The completion read repairs
assistant snapshot metadata only: replacing the transcript there would overwrite a queued
follow-up's live deltas.

### In-flight text

OpenCode reads a started reasoning part as `""` until its end persists it. A started text part
can show what has already been published, but not deltas still in the daemon's 100 ms batch.
The event stream is the only full copy of a reply in progress.

- The timeline holds received text by message and kind. Preserve the event's part ordinal for
  routing: only apply a delta or end if its named part is the reducer's target (last text or last
  open reasoning part). Append only what the target lacks.
- Restore the held text when accepting a page. For a part whose start this client saw, compare
  against the whole held text; otherwise align the page's suffix with the start of the received
  deltas and add the rest. An empty part gets all the text this client holds for it, without
  closing the part. A chat first observed mid-reasoning gets the missing beginning at the end.
- A reset clears held text; a disconnect alone does not. Accepted replay supplies the missed
  events. A cold start can seed held text only from the replica its replay point continues.

A text or reasoning delta does not invalidate a message page read or postpone its retry, because
the held text restores it; a part's start and end still do. Restarting on every delta kept a
streaming session's page from ever finishing: after three overlapped attempts recovery gave up and
dropped every event on the host until the stream paused.

Restore missing held text at page acceptance, so a delta received after the server built the page
is visible without waiting for the next delta. Replay buffered events the page did not cover; a
page can be built before those events are emitted. A whole part is exact, but a tail has neither a
page sequence nor delta offsets. With no new delta to test, a tail already present in the page can
count as covered. Repeated text can fool this check until the next delta or end corrects it.

Skip the full comparison only while the displayed text is still known to match the held prefix
(`verified`). Invalidate that knowledge wherever another writer changes the rows, including page
restoration and buffered replay, ended text, a kept-page seed and an older-page prepend. The next
delta compares in full once.

### Created sessions

A new session's first prompt waits until the subscription covers the session and its folder, the
demand its screen leases, and holds that demand through the first turn: a demand change while the
route is still loading would reset the stream. The created session's info seeds the store, so the
route renders before a catalog read lists it and its empty chat is not a blank load. The store keeps
that info until a published snapshot includes the session, because the first prompt takes its folder
from it while the first host sync is still private. The route opens once the prompt is on its way,
before its acknowledgement; opened at creation, it could show the session with no prompt in it.

A session this client created exists, whatever a read says about it for the next 30 seconds. The
native replica takes any not-found answer for a deletion and drops that session's data, so the
replica is never shown one: the store repeats a session read that misses a session created that
lately, including the info read the unchanged-chat check shares with the sync's own read, and the
route's own information, permission and form reads do the same, seeded from the creation record. The
route keeps loading rather than showing "Session not found". A catalog read that left before the
create omits the session; the sync does not forget it. Create starts no refresh of its own: the
`session.created` event lists the session and the first prompt's lease reads its chat. The retries
log console warnings, so the problem log shows what raced a create. After the window a not-found
read is believed again, and `session.deleted` always is.

A `session.created` on a ready replica takes no snapshot. The native reducer reads the new session's
info once and the catalog lists it; a new session has no messages, queued input or pending requests,
and what it gains arrives as events. A snapshot rebuilds the whole replica: a running selected
session has no unchanged range to keep, so it reads its newest page and every older page back to its
oldest loaded message, and the screen shows the published replica, which no event reaches, until the
snapshot publishes. A host that delegates creates a session every few seconds. A fork still takes a
snapshot (`needsSnapshot`): it copies history the reducer does not read.

The snapshot's catalog read also moved every row's `time.updated`, which OpenCode changes without an
event while a session runs and which subagent rows and agent history order by. So a burst of creates
costs one `session.list` that raises that field alone. That read also refreshes the kept
transcripts whose entry moved since the tail was kept, not merely past the sync watermark. A tail
that is still being read counts against the refresh budget across overlapping create bursts.
Refreshed tails enter bounded residency: a kept copy alone can be hidden by a live idle row.
Replay does not repeat an interrupted read, so wait for the created session's info and the catalog
timestamp refresh before treating the replica as resumable. A failed info read takes a snapshot.
The optional tail reads do not block resume; an interrupted one keeps its old tail.

### Failed reads

Bound recovery rather than waiting for a busy resource to become quiet: three attempts and thirty
seconds per resource (`packages/app/src/core/ext/resource.ts`). Exhaustion raises `RecoveryError`
and retains the previous published value; matching activity postpones a retry until a quiet
second, and execution completion can retry immediately. A disconnect or a new epoch invalidates
outstanding reads.

A live event stream can stay quiet after a snapshot read fails, so retry a failed read on a capped
delay; detach or a new epoch cancels the pending retry. Only a refusal the same request gets again
stays an explicit error: `bad_request`, `not_allowed`, `permission_denied`, `too_large`,
`version_mismatch` and a session that does not exist. `timeout`, `opencode_unavailable`, connection
loss, a code a later daemon adds and native HTTP, SDK and RPC errors retry, so a new refusal code
retries until it is added to that list. Classify failures by the underlying daemon code, not by a
transport wrapper that hides the refusal. The session screen lists each distinct read failure once,
because its snapshot and its own reads usually fail for the same cause.

Demand-owned reads retry typed daemon/transport failures, native 503/plugin-unavailable errors, and
recovery-budget exhaustion, subject to the refusal rule above. Other native 5xx errors,
parse/schema/type failures and unsupported methods stay explicit until refresh or invalidation.
Jitter the capped delay so catalogs and Settings opened together do not retry in phase. Keep the
retained value visible and cancel retries on detach.

Outside the just-created session window, a not-found read is permanent and is not retried. A recovery read that names a session
another client has since deleted must forget that session, as the selected-session reads and the
retained-session read do; letting it fail leaves the host in `error` with the deleted session still
in the catalog. The deleted event itself forces such a read to run again, against the catalog read
before the deletion. A live demand change that reads a session native no longer has ends the same
way, with the store back in `ready` ([Changing demand on a live stream](#changing-demand-on-a-live-stream)).

A selected session's own read does not hold back the rest of the snapshot. When it fails the other
reads finish and the store goes to `error`, naming the session, so its pane
shows the failure and the sidebar and History do not. Until a snapshot is published the store keeps
the session list those reads loaded, so the sidebar has its rows. A failure of any other read still
aborts the set and replaces the session's failure if both happen. A retained transcript is only a
cache, so its read is optional: a failure is logged, the old copy stays and the store is not in
`error`; opening the session reads it again and shows that session's own failure.

### Pending inputs

Host-wide pending-input discovery is auxiliary. A stalled `sessions.pending.list` must not hold the
native catalog or selected transcript in `syncing`. Selected sessions read their native permissions
and forms themselves without waiting for discovery to fail; that is not the fallback below, which
unopened active sessions use only after discovery fails or times out. Successful discovery does not
start it. Discovery retries independently on a capped delay and stops with its replica. Until it
completes, the replica cannot be persisted or resumed as a complete snapshot: replay cannot recover
pending inputs that were already present before its cursor.

The native SDK otherwise loads pending questions and permissions only for the selected session,
which loses unopened requests on a cold start or reset. One host snapshot therefore asks the
plugin's `sessions.pending.list` for them and keeps only nonempty results in the cache. Pending
inputs exist only in live location graphs, and native has no host-wide read of them, only one per
Location; a Location read boots a cold one, which must not happen. The plugin reads the Locations
OpenCode lists as live and no others: two native reads (`/api/permission/request`, `/api/form`) for
each live Location the sessions name, whatever their number, keeping the rows of the sessions asked
for.

The snapshot is on the path of "Updating messages", so the app asks only for what it has not read:
within one refresh a session that appears is read alone and a session an event touches is read
again. A refresh that an event on an unbroken stream starts (a rename, a fork, a deletion, a
committed revert) keeps what the replica it replaces holds, because every event since went into that
replica, except a session whose permission check below is unsettled. A reset or reconnect without
accepted replay rereads discovery coverage. Accepted replay preserves covered inputs; a live
widening reads the added scopes, unless it adds host-wide discovery itself.

If plugin discovery fails, the app reads those same two native endpoints for uncovered active
sessions, grouped by Location and bounded to four concurrent calls. An input-blocked session is
active, so this restores unopened attention without hydrating transcripts or booting every saved
folder. Event ordering still rejects late answers; coverage remains incomplete for unread sessions.

OpenCode drops a pending permission request without `permission.replied` when the execution that
asked is interrupted, and answers a later reply to it with 404. Sending a prompt does not drop it;
the prompt waits in the inbox. The open chat reads its own requests again on every execution end;
the replica behind the sidebar, dock, Command Center and History does not. So when an execution ends
while the replica holds requests for its session, the store reads that session's native list and
settles the held requests OpenCode no longer lists. A request asked after that read began stays.

A pending-input answer that is not installed when its session's execution ends is not coverage for
that session. That holds for an answer carried from the replica being replaced and for one that
discovery, its native fallback or a selected session's read still has in flight. The answer is
dropped and the session gets one fresh read, even if it is idle by then. An installed answer belongs
to the check above, which keeps the session unsettled until it applies to the replica events reach.
A disconnect, replacement or failure cuts off the check. A replica republished on resume or a
live demand change reruns it. A replacement snapshot rereads an unsettled session instead of
carrying its requests forward; a fresh read made after the cutoff already covers it. A failed
check repairs through a snapshot.

## Reads made twice at once

Opening a session or the new-session screen mounts several consumers that ask for the same thing in
the same moment: several views reading one folder's version-control state, four queries reading the
same plugin list, the screen, the store and a hook each reading one session record. Identical reads
in flight share one request. The NSH tunnel owns the rule (`packages/app/src/core/client/opencode/tunnel.ts`):

- A read opts in with `share: true`. Mutations never share; a caller that reads and writes opts
  in only for GETs.
- An identical read joins one in flight only while no event, gap or subscription change has arrived
  and no call that is not a shared read has gone out since it was sent. A caller that asks because
  an event arrived needs an answer that follows the event, and a read after a mutation needs one
  that follows the mutation. Sharing is never a cache: a read that has answered is not offered to
  the next caller.
- Sharers get the same result object and treat it as read-only. A refusal or a lost socket rejects
  all of them. Aborting is per caller: the daemon is told to stop only when the last one has left.

Repeats that do not overlap, such as a query that mounts again a moment later, belong to the query's
stale time, not to this rule.

Initial reader deferral covers only a scope addition already queued when the reader registers, not
every lease in the same commit: child effects can register before a parent's lease effect.
Already-covered scopes keep reading. A queued
addition canceled before settling must release its deferred readers even when no subscription
changes, and a read of the old subscription cannot be kept once the new one covers that folder or
session.

For an unseen session, read its info independently first, then lease its transcript and its folder
in the same commit, as two leases. An ID-only lease followed by its folder cancels and repeats an
unfinished snapshot, so no other view of the session leases its ID alone. Do not hold the session's
lease for the folder's identity: its stream and its writes would wait a round trip. A host refuses a
folder that no longer exists, and the leases roll back only the newest folder contribution, so the
session stays leased; drop the folder's lease once its identity says it is missing.

## Changing demand on a live stream

A live subscription change can resume when replay is supported and the held replica is complete.
The tunnel sends `resume` with the stream
position and, when the demand widened, `replayDemand`, the part of the demand the position was earned
under. The daemon replays what that part missed, then delivers the whole demand live, so the
sessions and folders the change added start at the response and get no half of a history. The tunnel
ends in `resumed` with `added` (`OpenCodeAddedDemand`), and the store reads only the added sessions'
info, chat and queued input and the added folders' global forms. Everything it already held stays:
the catalog, the statuses and pending inputs of every session, and the chat of every session that
stays selected.

The rules that keep it consistent:

- **Resume only what the replica was complete on.** Completeness is taken when a change begins and
  kept through a second change before the first answers. A sync or a read in flight at that moment
  sends the change to a snapshot, as a reset does. A selected session without a confirmed message
  page still needs a read: replay carries changes since a cursor, not its pre-existing rows. Catalog
  entries alone are never saved as empty pages. Cached catalog data can seed the list, but an
  unverified empty page cannot satisfy a transcript read.
- **Events of the old subscription are dropped while the answer is on its way**: the replay delivers
  them, so none repeats. The resume point does not move for them.
- **The point stays within the demand it was earned under** until a cursor passes where the added
  sessions' reads began (`advance` in `tunnel.ts`). A reconnect from an earlier cursor would
  otherwise replay events their reads already hold.
- **Events of an added session during its reads repeat the read** when they would invalidate it in a
  snapshot; the events of everything else apply as they would on a ready replica. An event only a
  snapshot can take in (`needsSnapshot`: a forked, deleted or renamed session) waits for the read to
  publish, then takes one.
- **A missing added session does not block `ready`.** Forget it and remove it from demand, then
  finish and publish. Only a full snapshot bumps the epoch and restarts; these added-scope reads
  must not, or the store stays `syncing`. Other failures go to `error` and retry on the capped delay.
- **Adding host-wide discovery requires a snapshot.** The earlier demand did not cover it.
- **Confirm replay-demand support on this connection before resuming a live change.** Without
  that support, a daemon can replay the widened demand instead of the old scope. Unknown support
  or a `replayed: false` response means reset.
- **Held reads answer only the snapshot that made them.** The held copies, primed answers and shared
  first reads in `synchronize` stop once it publishes (`settled`): a session added later must not be
  answered from a cache that is no longer checked against the catalog.

Resumable listeners keep their data across a change, except a listener scoped to an added session or
folder, which was read before the stream covered it and reads again. The rest get a `reset` for every
change; make a reader resumable only when the replayed events alone keep its data current.

NSH keeps up to six recently-left idle chats resident, evicting the oldest first. Running chats
follow the lingering rules below. A chat no screen shows, resident or lingering, keeps only its newest
20 messages within about 512 KB of message JSON (`AWAY_CHARS`), and trims again each time 20 more
arrive. It always keeps its newest message, a running execution from its prompt (a range without it
does not read as running), and, when it was left scrolled up, everything from a page above its
reading place down, so it returns there at once. A trim changes no history, so the history epoch
holds, but it drops the native cursor: the next older read rebuilds the paging position (see
[Persisted cache](#persisted-cache)), and an older page read across a trim is discarded. On the Mac
and iPad the last two session screens stay mounted (`SessionPages` in `navigation/screens.tsx`): a hidden one
still holds its timeline, so it neither trims nor drops its events, and it shows again without a read. It leaves
once its chat grows 20 messages while hidden, and the timeline then trims as any left chat's does. A resident
chat's events stop with its demand, so a return reads its info and one `limit: 1` message. If its
history fields are unchanged, nothing is running, and the newest message matches the loaded head by
ID and times, keep and verify the entire kept range. Otherwise reread the page with the old rows still visible. A slow open
probe shows "Updating messages" after the open delay; a failed probe shows its error over the kept
transcript. A selected chat gets the same kind of check after a reset
([Persisted cache](#persisted-cache)). The resident set is dropped when a snapshot publishes a new
replica, and a plain reconnect after a session left still reads again, because replay covers only
the demand.

Discovery still brings every session's turn ends, and the native reducer puts an idle row in the
replica for each, in a chat never opened or already evicted too. Those rows are not its history.
Shown, they made the chat look loaded, so its first read said "Updating messages" instead of
"Loading conversation", and the SDK took them for held rows to bridge its newest page to. Opening a
session whose family nothing open, resident, confirmed or being read holds drops them first. A
session this client created keeps its rows.

A session left while it runs stays in the demand instead. OpenCode returns an in-flight reasoning
part as `""` until it ends, and a text part only as far as it has published, so the session's events
are the only full copy of its reply so far. Evicted, its return would show only what arrives after
the page read, or nothing once that read has overlapped the stream three times and recovery gives
up. Lingering, it stays selected in the replica with its events and held text, and a return reads
nothing. It leaves with the first demand change after it is idle, when a screen leases it again, or
as the oldest of more than six (`LINGERING_SESSIONS`); a status unknown while the stream is away
keeps it. It never leaves on its own: its execution end starts a completion read, and a demand change
during that read aborts it and ends in a snapshot. A running session pushed out by the cap is
evicted, and a return shows its reply's beginning only once the reply ends.

On a phone, each running root chat, newest first, lingers the same way though nobody opened it
(`runningRoots`, `holdRunning`), so a switch to it shows its reply so far at once. The six count both
kinds. A root chat that starts running joins the demand once the reads in flight, which a demand
change would cut off, have ended, and leaves with the first change after it ends. Low Data Mode and
Data Saver hold none. One let go because its read failed (`refusedRunning`) is not held again until
its run ends. Subagents are not held: the sidebar does not list them.

A host refresh, or a demand change that adds it, reads a lingering session with the rest, but no
screen shows it, so a read of it that fails or keeps overlapping its reply fails only itself;
otherwise three part boundaries in a row would hold every event on the host. The events those reads
overlapped are lost, so the session is let go and a return reads it as any session left. The failure
is judged when the read fails, not when the refresh began: a screen that took the session back
meanwhile makes it the open session's failure, and recovery reads it again once its activity
settles. The saved cache records the lingering sessions, so a cold start lingers them again instead
of taking the saved demand for its screens'; the saved replica keeps the demand's last sessions, so
it lists lingering sessions before the screens'.

Opening a chat navigates immediately. An eligible [persisted tail](#persisted-cache) already in
memory seeds the timeline in the opening commit, before the subscription answers. On a phone, the
drawer stays until the chat displays its rows if there are rows to show; otherwise the shell closes
it. A check superseded by a newer selection must not launch a page read.

Seed only a settled tail for an idle chat whose catalog `time.updated` matches the saved value.
The return probe must also match `time.updated` from the host: an edit inside the tail can change it
without moving the head. Only a successful probe or page read verifies the seed; it cannot answer
later reads. Do not show stale tails or seed an unfinished reply or active compaction (its native
summary is `""`). A background tool can outlive the execution and does not by itself make the tail
unsettled.

The resume point can lag a widening: the cursor covers the added sessions only once a frame passes
where their reads began. The daemon says when nothing is left to replay (`replayedEvents: 0`) and the
tunnel then moves the point to the response's position at once; otherwise the next frame does. A
change before either happens adds the still-uncovered sessions again and reads them again, rather
than resetting.

## Resuming after a disconnect

Keep mounted desktop data subscriptions alive when the window loses focus, hides or minimizes.
Attention controls notifications and read markers, not replica lifetime. Releasing and rebuilding
demand on those transitions resets a live subscription and can replace an in-flight reply with a
snapshot. Native iOS/Android backgrounding detaches the host's wire subscription for OS suspension.
Keep the focused view's logical lease until navigation or unmount: releasing it as well clears
replay coverage and can evict a running transcript. Consumers still report inactive while
suspended; the retained lease does not keep network reads running.

Resources without a native change event still need targeted attention-return invalidation.
[Scheduled recovery](accounts.md#claude-pool) uses that path, never a reconnect or transcript reset.

The session toast follows why the store synchronizes (`SyncCause`; the rule is
`resolveTimelineSyncState`):

- Opening or changing the viewed lease (`open`) shows "Updating messages" after 500 ms.
- A lost stream (`reconnect`), every loss but a window's own detach, shows "Reconnecting" at once,
  through the catch-up. A loss of the daemon connection itself is always "Reconnecting".
- A native window detaching itself and returning (`resume`) and an event, a retry or a failed
  completion read repairing itself (`repair`) stay quiet until a 3 s ceiling, so a stuck sync stays
  visible.

A chat this client just created also uses the 3 s quiet ceiling; daemon loss still shows
"Reconnecting". Inactive and archived chats show no sync toast. An active chat without displayed
history shows "Loading conversation" while connected, upstream available and syncing, rather than
an update toast.

The toast describes the open chat, not the host snapshot. Once the check in
[Persisted cache](#persisted-cache) verifies that chat unchanged, hide its update toast even if
other required snapshot reads are finishing. Pending-input discovery does not block publication of
the catalog and selected transcript.

The daemon retains a bounded suffix of the shared OpenCode stream, so a short disconnect replays what
the app missed instead of repairing from snapshots. The wire rules are in
[protocol compatibility](protocol-compatibility.md#recovery).

The SDK tunnel keeps one resume point: the cursor of the last event message its listeners received,
with the demand that earned it. The point survives a lost socket and an empty wire demand, such as a
suspended native app. A new subscription resumes only when its demand is within that demand, because
the replica holds nothing from before the cursor for anything added; a live change resumes with
`replayDemand` ([above](#changing-demand-on-a-live-stream)). See
`packages/client/src/opencode/tunnel.ts`.

After `replayed: true`, a listener registered with `{ resumable: true }` gets `resumed` and then the
missed events as ordinary events. Any other listener gets a `reset` and reads again, so opt in only
when the replayed events alone keep its data current. The host store can resume without snapshots
only while its complete replica survives. Releasing a session lease on navigation can evict history
after disconnect, so accepted replay still needs snapshot repair in that case. A repair or
completion read cut off by disconnect also runs again. Replayed events still cost what they cost
live: a completed execution rereads its messages, and a rename reloads the list.

A host that comes online while its stream is idle, subscribing or disconnected holds its snapshot
reads (the catalog, the marks, the watched folders' commands) until the stream's first frame. A
`reset` reads all of them once and abandons any read already started, so reading at once on coming
online asked everything twice and used only the second answers. A `resumed` leaves them to the
replayed events and reads only what has no event: the hidden projects, the control folder and the
identity of every known folder, which says whether it is still on the disk. That needs a whole
catalog, one whose last full read ended and with no catalog read since then still out or failed; a
read the drop cut off counts as failed, and then `resumed` reads everything like a `reset`. A live,
failed or `upstream_down` stream sends no such frame, and the host reads at once.

Nothing repairs what a replay leaves wrong, so two rules bound it:

- **The latest word wins, not the latest answer.** Reads overlap, and one asked before an event or
  before a newer read can answer after it. Such an answer is left out, and what it was asked for is
  read again where the event tells only part of it: a chat's pending cards, its record.
- **A full read at most ten minutes old.** When a `resumed` finds the last one older
  (`FULL_READ_AGE_MS`), the host reads everything once more, 2 seconds later so the replayed events go
  first. The rows stay, a record that says the same keeps its object, and a failure shows nothing. A
  short drop therefore costs a few small requests, and a mistake no event corrects lives until the
  first reconnect after those ten minutes.

OpenCode tells a chat's agent, model and permission changes only to the clients that have it open, so
opening a chat reads its record.

### What a reconnect reads besides the chat

Accepted replay is not itself a reason to refetch event-backed data. Data that can change without
an event, such as the working tree, has separate refresh rules.

- **Catalog data** follows native change events and their coverage. The per-folder `/command` and
  `$skill` catalog reads `command.list` and `skill.list` together. A mounted chat keeps observing it
  while hidden or reconnecting; a same-commit handoff can preserve observation. Folder events need
  a lease. A catalog left unobserved is stale and its next observer rereads it. Replay delivers
  missed invalidations; a disconnect ending in reset, restart or overflow requires repair where
  coverage was lost. When a folder comes back without replay, reread its observed catalog. An
  unrelated live demand change is not a reason to reread still-covered data. A send trusts the
  catalog only if a writable chat observes it, it is fresh and it contains every slash name in the
  prompt; otherwise reread it.
- **Resource reads** that outlive a view register `{ resumable: true }` and pass the frame to
  `followConnection`: `resumed` keeps the value, `reset` reads again. The replay's own events
  invalidate what they touch.
- **Folder reads a composer shows** (Agents, models and the default model; the MCP policy) are kept
  per host and folder, so the next chat in a folder shows them at once instead of "Loading" or
  "Connecting". Between views a listener that reads nothing marks them stale on their events, on a
  `reset`, and when the folder comes back into the demand (the store gives that listener a `reset`);
  the next view reads only then, or after 5 minutes unviewed, with the kept value on screen. The
  entry keeps one listener for its whole life: a new registration always hears a `reset`, because the
  store replays its current state in plain form, and would read everything again. The OpenCode
  service state is kept per host connection: the daemon pushes every change to every client, and the
  next connection reads it again.
- **Branch and working-tree data** can change without an event, so every reconnect reads it once. The
  daemon coming back and the stream resuming both announce it, and every view of a folder listens;
  the invalidation is coalesced per tick and keeps a read already in flight (`KEEP_IN_FLIGHT`), which
  started after the stream was live.

The catalog reads are not held back for the chat's sync: they run in parallel with its reads. Every
call that names one query key and nothing else shares one invalidation per tick, because each view
of a query registers its own listener and each call would otherwise restart the read the last one
began.

## Persisted cache

The host store keeps a bounded native replica on the device in two parts, so a cold start can render
it before admission or network reads finish.

- **The envelope** is one versioned value per host that seeds up to 500 active session records and
  pending cards before the first sync. It is saved after each catalog read and when pending cards or
  project reads change. A later change of the catalog schedules a save only if the next launch would show it
  wrong without one: a session added, removed, archived, unarchived or renamed, at most every 10 s
  (`CACHE_SAVE_INTERVAL_MS`). Any other change (usage, a run's times) marks the envelope out of date, and it
  is written once when the app hides or closes. Those events arrive on every step and the next sync replaces
  what they changed, so writing up to 1.5 MB for them costs the phone for nothing. It holds the time it was
  saved (`at`, the offline note's "last updated") and the person it was saved for (`person`: Trustme's
  signed-in person, set by `HostStore.setPerson`; a replica of another person is dropped before it shows).
  History's archive needs a connection. A cold start parses
  the value whole, so `REPLICA_CHARS` caps it at 1,572,864 characters. The app trusts
  what it saved: only the version is checked, because checking every field of 300 sessions cost as much as
  two thirds of parsing them. Raise `REPLICA_VERSION` whenever a saved shape changes, which leaves the
  older file unread. A file that throws while it is read or shown is removed, and the host is read as on a
  first start. A saved replay
  point needs the newest page of every chat its demand names, open or lingering. If trimming drops
  an oldest page the point needs, drop the point too. Keep Android cache data out of backups
  ([security](security.md#network-and-admission)).
- **Kept values** are small, named values of the host beside the pages, `opencode-kept:<host>:<name>`
  (`cache/kept-store.ts`, `HostStore.keep` / `kept`): Trustme's agents, people and automations, and a session's
  last `work.state` (only when it has links or a repository). Each carries its person. At most 64 per host and
  4 MiB together, 512 KiB each, the least recently saved first. `ExtResource` takes one and shows it until a read
  answers (`showKept`): it never counts as current, so the resource still reads when the host is there.
- **Stored pages** keep the newest retained page per chat outside the envelope: what a chat no
  screen shows keeps in memory, the newest 20 messages within about 512 KB, never more. Open from disk
  only if the page validates and its saved `time.updated` matches the catalog; verify it like a
  memory tail. A cold start opens the chat before the replica or the catalog is there, so both of
  them hand the open chats to their kept page when they arrive (`seedKept`). The per-host caps are 20 entries and 16,777,216 characters, least recently used
  first (by last open or save), the preload's pages before any of a chat that was opened, with age and per-entry limits. Preserve stored file references where present; not all
  payloads are inline. Compatible pages can survive app upgrades. Bump `TAIL_FORMAT` (currently
  `2:nsh`, which cleared the 200-entry pages) when the stored core message or inbox shape changes
  or the retention rule does. A run's end saves its chat's page after the quiet alone, not after the
  10 s spacing: the page is final then. Drop a tail when its chat is
  deleted, missing from the refreshed catalog or listed with a newer timestamp. `sweepTails`
  removes pages for hosts no longer saved; check the saved hosts after enumerating the keys.

Besides the open chats, memory keeps a hot set of tails: the root chats the
[preload](#root-chat-preload) reads and the sessions opened last. A tail that leaves it is stored,
unless its catalog entry moved meanwhile; a save stores the rest. None of them goes into the
envelope unless the replay point names its chat. A save writes the envelope and only the stored pages
that changed; every page write takes the envelope's writer fence. Host removal and password changes
clear all three parts and fence out older queued writes from other windows. The hosts share one 100 MiB budget
(`CACHE_BUDGET_CHARS`, characters of JSON, about bytes): a host's share is that over the number of hosts, split
70% pages, 15% replica and 15% kept values, each also held to its usual cap, so one host alone keeps what it
always did and six hosts give pages way first, the least recently opened chats going first. Larger catalogs render their
saved slice while fetching the full list; they cannot resume from an incomplete replica. Explicitly
loaded older history stays in memory under its session lease, not in this disk budget.

Save the data and its replay point atomically, only after snapshot, completion and permission check
reads settle. Saves start at least 10 s apart (`CACHE_SAVE_INTERVAL_MS`): each save serializes the
hot replica. Checkpoint long replies when the reads allow it; after a reload or crash, resume
from the last completed save and replay the rest. Hiding the app and quitting the desktop app save a changed cache at once. A flush
that a read or a settling pass holds up on a live connection resolves with the save after it; one
that anything else holds up, such as an offline host, resolves at once, and the last save stands.
Seed the point before subscribing on a cold start. Pairing newer data with an older cursor applies
deltas twice; the reverse loses them.

After a reset, compare native `time.updated` with cached metadata and the last successful sync's
`serverTime`. Refresh the open session's latest page and the few most recent changed tails in
memory, skipping unchanged ones newer than them; drop older changed tails rather than read a dozen
pages on every snapshot. Stored pages are never read for the cache: one that changed is dropped and
read when its chat opens. Updates at or after the watermark count as changed. Keep the daemon's clock
as the watermark. The native list has no timestamp filter, so repair still pages through catalog
metadata.

A selected session that has not changed keeps its whole loaded range, older pages included, through
that reset instead of reading its latest page again, and its toast never shows. Its info must equal
what the replica holds with `time.updated` before the watermark, the session must be idle in the
replica and in `session.active`, the replica's newest assistant message must be finished or closed
by an idle, and one `limit: 1` read must return the newest message the replica ends with, at the
same times. The info alone is not enough: text deltas and shell messages do not move `time.updated`.
Anything else reads the latest page, including a reply in flight at disconnect. A chat that opens on
its stored page gets the same check, against the info the page was stored with: unchanged, the page
is the chat and nothing more of its history is read (the inbox, permissions and forms are, in
parallel with the check); changed, the latest page is read as for any open. A kept or restored
range can lack a usable native cursor after eviction or seeding. When an older-page request needs
one, rebuild the native paging position through the host at the oldest kept message. Keep the range
visible; clearing it blanks the chat, and using a cursor from a longer window skips messages. Do
not synthesize a native cursor.

Restore the saved folder and session demand during cold startup, until its consumers have
reconstructed their leases. A late session or account-control lease must not throw away a successful
replay: adding the open session after the first subscription resets the stream and reads a streaming
reply from an empty snapshot. If a saved folder is refused, fall back to the actual live selection.

## Root chat preload

On iOS and Android, while the app is idle, each host store reads the newest page of every root chat
it has no current tail for, in memory or stored, and keeps it as the chat's tail, so a switch to a
chat never opened shows rows at once (`seedKept`) and is only checked. Root chats are the sidebar's
own: no subagent, archived chat or side chat a session owns, and at most the newest 20
(`PRELOAD_ROOTS`). The open sessions' families are skipped because the stream keeps them current.

- The page goes into the kept tail only, never into the live replica: residency bounds every page
  the replica holds, and a read outside it grew the replica past that bound. Its rows reach the
  replica when the chat is selected.
- A chat whose catalog entry moves is read again `PRELOAD_CHANGE_MS` after its latest move. A running
  chat is not read: its tail would end in an unfinished reply, which `seedKept` never shows, and a
  read every few seconds of a busy chat costs megabytes an hour. The run's end moves its entry.
- One read at a time, once the user's touches and the host's own reads have been quiet, with the
  window visible, the stream live and the snapshot settled, and then in an idle frame. A touch, or a
  read the host starts for the screen, aborts the read in flight, so it never shares the tunnel with
  the open chat's check and page. An abort is not a failure.
- A preloaded tail goes in among the kept tails by `time.updated`. The hot-set bound drops from the
  front, so it lets go of the chats that changed longest ago, and those become stored pages.
  Appended newest first, the bound dropped the newest roots, and the preload read them again on every
  selection. The preload remembers the update time of each tail it kept and reads none of them again
  until the chat moves.
- NSH's `network().constrained` stops phone preload under iOS Low Data Mode or Android Data Saver.
- A stored page the preload wrote is marked, and opening the chat clears the mark. The preload takes
  only the slots no opened chat holds, so it never pushes an opened chat's page out: its pages replace
  each other, and with every slot held by opened chats it reads only chats that already have a page.
- A root chat with a page stored at its catalog entry's `time.updated` counts as having a tail, so a
  restart reads none of them again.
- Opening a phone's sidebar pulls up to six changed roots by catalog `time.updated`, once per
  five-second window. It waits 250 ms after host reads; sidebar touches do not delay or abort it.
  The same open warms the stored tails of up to twelve recent roots into memory for immediate
  seeding on selection.
- Back off with a doubling delay and give up on a chat after three failures. Do not retry a
  deleted chat. Cancellation or an ended connection is not a failure: wait until the host is
  ready and quiet again.

## Session list

A snapshot reads the **active** sessions: `readCatalog` passes `archived: false`, so a host with a
large archive does not resend it on every open, reconnect, `session.renamed`/`deleted` refresh and
burst of creates, and the persisted cache and the pending-input read stay small. The archive is a
separate source, `store.archivedSessions`, that reads `session.list({ archived: true })` while
something observes it and drops the value when the last observer leaves. A view that needs archived
rows by id opens the session or observes the source. A session archived on this device stays in the
catalog (marked `time.archived`) until the next snapshot, and is added to the archive list at once.
History observes the archive and reports loading or failure. Command Center observes it for
workspace search and briefly after the query clears. While observed, read and add the row on
`session.archived`, remove it on `session.unarchived` or `session.deleted`, and refresh a listed
row on rename or move. A reset rereads the archive. An unarchive of a session the active replica
never held also rereads the active list, since the reducer has no row to update.

Rows are live store proxies that mutate in place, so the catalog, the folder lists and
`sessionInfo(id)` publish plain copies. The store keeps one copy per session id and hands the same
object out again while the row serializes the same, in every list and across snapshots (each
published replica is a new store). A change to one session replaces that session's object and the
arrays that hold it; every other row stays `Object.is`-equal, so a memoized sidebar row, a keyed list
or a derived tree does not rerun for it. Serializing a row is also what subscribes a computation to
all of the row's fields, so compare through the stable copy rather than by `time.updated`:
`session.archived` changes `time.archived` and leaves `time.updated` alone.

## Native identity

Use native message IDs throughout send, retry, fork and revert. Generate prompt IDs ascending in
creation order like OpenCode's own, so a prompt sent here keeps its place among the host's messages.

A committed revert uses transcript order, not ID order (OpenCode #68219). `session.revert.committed` cuts at the boundary message's place in the
transcript (`message.list` order, by `seq`): message IDs do not sort in that order, because a queued
prompt keeps the ID it was admitted with and automation prompts are `msg_aut_*`. Hoorse never applies
the client reducer's cut for it: the event re-reads the transcript head and inbox. A staged revert
cuts the prompt outline at the boundary's place in the prompt index, falling back to its place in the
loaded transcript, and to ID order only when the boundary is not loaded.

A failed prompt retry reuses its complete original input, including the ID. Editing as new permits a
new ID. Keep the draft until the request succeeds, and preserve edits made while the request was
pending. The composer owns that transaction; it does not insert a second local transcript row.
Connection loss leaves the mutation's outcome uncertain; follow
[mutation recovery](protocol-compatibility.md#recovery).

Native messages and parts supply display identity. Namespace tool IDs by message: model call IDs can
repeat across messages. Preserve text/reasoning part ordinals rather than deriving keys from their
changing text.

Fork's native `before` boundary is exclusive. Resolve the successor from the native ID list,
including hidden idle or synthetic messages; the next visible row can skip the correct boundary.
Fork through a reply's closing idle: without it the copied execution has no closing marker. If
an older fork lacks that marker, do not show an inherited execution from before the fork's creation
as still running.

Side chats keep inherited fork history as model context. Their visible timeline and prompt index show
only messages created in that Side chat. Keep those display filters separate from the native history.

## Rows and execution boundaries

Keep display projection separate from native history. A native idle marker closes the execution; user
and synthetic messages can open it, a subagent's question and permission notices included (the plugin
wakes the parent with them). A synthetic message still in the inbox opens nothing. Synthetic subagent
markers carry their native child identity and attribution. Read that attribution from native metadata. Failed executions must remain visible after
idle without repeating the same failure from both assistant and idle records.

Compaction projects to the existing status marker without its summary text or an expansion control.
Failed compaction projects to an error notification.

Keep settled question cards visible when their turn's work collapses. They read the loaded tool input
and `metadata.answers`, never individual form history. Native human and delegation replies both use
`form.reply` without responder attribution, so the card says "Answered" without naming an author.
Only native `aborted` with "The user dismissed this question" means Dismissed; other interruptions
mean Canceled. Tool execution failures keep their native message.

See [timeline performance](agent-stream-performance.md#invariants) for live/history placement and
settled row identity, and [timeline disclosure](agent-stream-disclosure.md) for scroll anchoring.

## Native message pages

Set `order` only on a `message.list` request without a cursor. Cursor requests must omit `order`;
OpenCode rejects both together. The native cursor retains the initial request's ordering.

## Older history

Opening a session starts at the latest 20 native messages, subject to the adaptive page limit below. Scrolling upward reveals locally loaded
rows, then fetches one older native page through the host store. Native pages can split an
execution; the local render window still respects its available execution boundaries. An empty page
establishes the end of history, because a nonempty final page can carry a cursor.

A re-read of the newest page keeps what is loaded only where the two meet. A page that shares no message
with the loaded range stands alone and takes its own cursor: more arrived than it holds, and kept,
the old range left a hole that nothing filled. A reader scrolled up in that range is read back to it
first, up to 500 newer messages, so their place holds (`readBack`). A re-read that loses the oldest
held message (a rewind from another client) takes the new cursor too: a native cursor names a
message, and once that message is gone it answers an empty last page.

Folded turns can leave a chat shorter than its viewport. Nothing scrolls, so nothing would ask for
older history, and an underfilled chat loads older pages on its own until its rows fill the viewport
or history ends, at most five pages per fill. A page that fails or adds nothing ends the fill, and a
reader scrolling to the start of the chat begins another with a new budget. A reader who scrolled to
the start before or during the fill keeps loading while they stay at the start: a wheel at the top of
a short chat scrolls nothing, so the fill's page is the only request it makes. The fill waits for the
host snapshot, because cached rows can be shorter than the chat the host holds. A settle can read
rows the layout has not finished measuring, so a fill can load one page more than the viewport
needed.

Pagination reads the list's offset as of the last page that landed. A landed page moves the offset to hold the reader's
place, and no scroll event reports that until the next frame; the offset from before the page said the reader was at the
start, so each page loaded another, and a host that answers within a frame loaded the whole chat (99 reads for a
2000-message chat from one scroll to the loaded start). The stored offset carries the progress key it was read at
(`offsetKey` in `agent-stream-view.tsx`), and one from before the last page counts as away from the start.

Keep explicitly loaded pages while a screen shows the session. Demand changes and reconnects preserve
that range; once no screen shows it, it trims to the newest page as described in
[Changing demand on a live stream](#changing-demand-on-a-live-stream), and reopening after eviction
starts at the latest page. Host demand caps concurrent
sessions at 32. The fill is the only automatic paging,
and its page limit is what keeps it from draining remote history in the background; do not raise the
limit or add a moving window. Explicit Find searches load older pages; prompt navigation pages
through native user messages.

If a page exceeds the tunnel limit, shrink it at the same cursor and keep that smaller budget for the
lease. For a file-heavy singleton, `sessions.message_index` can recover its original JSON in bounded
chunks. This covers inline files as well as blob-backed native history without requiring native
media flags or rewriting stored messages. Recovery retains the native window, ID and cursors; a
changed digest abandons the partial assembly and keeps the published snapshot. Snapshot recovery
spends its existing resource retry budget on that overlap; ordinary paging keeps its retry action.
The paired plugin/app contract bounds each transfer to 2 MiB and assembly to 32 MiB, while keeping
the 8 MiB guard for content other than native file payloads. Messages beyond those bounds retain
"Message too large to show here" at the native paging position. Preserve their original structural
role: an oversized assistant must not become a user prompt, and an idle record must still close its
execution.

On an overlapping head retry, the SDK separately refreshes retained unsettled rows by ID before
publishing. If that read exceeds the tunnel cap, keep the row already displayed and publish the new
head. This optional refresh does not get to block the transcript; cancellation and deletion still
take the SDK's normal paths.

Two readers page the whole history for their own purpose, and neither starts over on a new prompt or
a returning connection. The prompt index shared by the desktop outline and
[Jump to earlier prompt](keyboard-shortcuts.md#command-center) reads user messages from the oldest
and keeps the last nonempty page's cursor, so the next read continues after its last message; a
removed message changes the history epoch and restarts it (`readPromptIndex`). An automation's prompt
is a synthetic message (2.6.0), and `message.list` takes one `type` with no list and no metadata filter
(checked on 2.6.1), so the synthetic messages are a second paged read with its own cursor, run beside the
first. Only the automation's wakes (`isAutomationWake`) enter the index; the other synthetic messages
(subagent and peer notices, job ends) are read and dropped, so a session full of them pays pages for nothing.
The two reads merge by creation time, and a wake leads with the timeline's `Automation: name` label,
so its reply marks it in the rail. Search indexes up to
16K characters per prompt from native display text, context labels and that label, separate from its short
outline preview. Read up to 200 messages per index page with the same oversized-page
fallback. A phone reads this index only when the picker opens; index reads do not prepend transcript pages. Selecting a result
loads only as far back as the target through the outline's existing history-window operation.
Pending inbox prompts, staged-revert tails and inherited Side chat context stay out of the picker. A
disabled outline stays hidden; jumping does not enable its per-delta tracking.

The task pill has no native todo read, so a session with no todo is proven so by reading every
assistant message once. It can show a completed `todowrite` from the loaded projection before any
scan. Start the native scan after a row reaches the viewport, or after the bounded ready/idle
fallback when no row renders: a scan can walk a whole long turn and must not compete with first
paint. The finished scan is persisted (`@hoorse:todo-scans`) and trusted on the same terms as the
in-memory one: the session's update time and rewind state are unchanged and its newest assistant
message is the head the scan knew. A session it has scanned before is confirmed by one `limit: 1`
read of its head, and a replayed stream keeps its list without any read. A changed session timestamp
still rescans: it cannot tell an append from an edit to an older message. A todo write's event carries
the whole list it wrote (`metadata.todos`): that list replaces the held one without a read, shown or
kept while away; a write whose list is missing or doesn't parse reads again, as a rewind does.

Give `AgentStreamView` the timeline's pagination source. Leave prepend correction to the existing
[offset owners](agent-stream-disclosure.md#who-owns-the-offset); do not add a scroll-height
adjustment at the screen or network boundary. A failed page leaves the transcript visible and
offers an explicit retry.

## Verification

Use the package runners in [testing](testing.md#runners). Check recovery, paging and sync status at
the affected boundary. Apply the platform evidence bar in [QA](qa.md) before claiming native scroll
or selection behavior.
