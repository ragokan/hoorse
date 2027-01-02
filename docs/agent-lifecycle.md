# Session lifecycle

OpenCode owns sessions, messages, titles, inboxes, forms, tool permissions and execution recovery.
The Hoorse daemon observes them. A daemon restart does not interrupt a session's OpenCode
process. See [OpenCode](opencode.md) for service restarts and replacement.

Address a session by `(serverId, sessionID)` in Hoorse. A folder can hold several sessions;
sharing a folder does not make them one conversation. Native `parentID` establishes ancestry ([delegation](#delegation)).

## Execution

Use native `session.execution.*` events and `session.active` snapshots. OpenCode emits neither
`session.status` nor `session.idle`. Its experimental job list describes background work, not
session execution state. A lost connection leaves the outcome unknown. Reconcile before
retrying a mutation; a timeout can follow successful admission.

Normal composer sends use native prompt admission. Steer joins the next execution step; Queue
waits for the current run to finish. Sending leaves running tools and pending permissions intact.
Use Stop to interrupt explicitly.

A turn that ends early (Stop, a failure, Deny without a message, Dismiss) leaves its undelivered
steers in the inbox with the session idle, and the next prompt would deliver them first. After Deny
or Dismiss the app delivers them itself. Otherwise, a steer admitted before the last `idle` record is
not drawn in the chat: the composer lists it as **Not sent yet**, with Send now and Remove. OpenCode
refuses to steer a steer again, so Send now switches it to `queue` and back. A cancel answers OK for
a message already sent, so Remove looks the message up afterwards.

An accepted queue-first draft must clear even if the host drops during cleanup. Keep cleanup
as a host/session-scoped, persisted task in the queue track, independent of composer Retry.

- Persist only original/copy IDs, never another queue of prompt payloads.
- OpenCode has no atomic reorder API, so queue-first re-admits copies before removing originals. Reconcile delivered or externally removed originals before retaining their copies.
- Concurrent clients can still race the native read/cancel boundary; retry the cleanup task rather than sending the accepted draft again.
- Cleanup needs writable storage and resumes after reload only when you reopen that session; until then native can drain duplicate entries.
- If app contexts share storage, run a saved cleanup in only one of them. Shared storage does not coordinate cleanup across contexts, and simultaneous cleanup can lose a prompt.

**Fork to a new session** uses native fork on the source host. Native fork cannot cross independent
OpenCode servers, so **Fork with transcript** prepares the draft app-side. Its text attachment stays
inline to travel without a source-host upload. Reads start newest-first and follow the
[native message paging rules](timeline-sync.md#native-message-pages). The draft copies the composer's
live Agent, model, thinking level and permissions. Switching hosts resets them to destination defaults.

Side chat uses a native fork shown as a tab ([stored state](side-panel.md#stored-state)). The plugin
adds a reminder to the agent's model input while the fork is registered as a Side chat. The reminder
does not add an OpenCode history entry; the provider may keep its own transcript. A turn started
before the tab is registered can lack the reminder; later turns in the registered Side chat get it.
Selecting an unregistered tab does not enable the reminder. Start a new Side chat to get it.

`/btw` uses one-shot `session.generate`. OpenCode owns automation delivery, including new subagent
sessions that finish without reporting back. There is no daemon continuation or title engine.
Claude placement and process handoff follow the [cc-proxy launch contract](accounts.md#claude-launch).

### Peer messages

Agents can send or check a peer session in another project on the same OpenCode service. The
[plugin](../packages/oc-plugin/README.md#same-host-peer-messages) owns authorization,
inbox admission, and reply limits. The app shows a message that carries OpenCode's
`metadata.sessionOrigin` as another chat's, not as your prompt: a **Message from** row, and
**From** in the queue; select the name to open the sender. Such a message has no user
bubble, place in the prompt rail or ↑ recall, History preview, unread entry
or notification of its own. A receiver's later turn follows the normal completion rules.
See the [plugin's peer messaging contract](../packages/oc-plugin/README.md#same-host-peer-messages)
for receipt retention and the native cancellation race: a cancel after the final inbox check can
be undone by the wake request. If the note is then delivered, it can be replied to.

## Background shells

The focused session's Background work panel follows native job events. Waiting discovers running
jobs of every kind across the host (shell, Code Mode, subagent launch, media) without demanding
those sessions' transcripts, as the plugin's notification settlement counts them. A child stays
working while its native launch job, a job of its own or any subagent below it runs, and needs you when
one below it does: the Subagents pill shows that, and "Archive finished subagents" leaves the child. A running job's row shows the progress
OpenCode reports for it, as the TUI does: the share done, else the step it names. Only a video render
reports progress in 2.6.0.

Stop cancels the job without deleting its shell handle. Expand a shell row for output and a
copyable log path on the executing host. Running output follows the newest line until you scroll
up. Reads run only while the row is open; elapsed-time ticks do not read the host. Up to ten
jobs observed finishing stay until you select **Dismiss** or leave or reload the session view.
See [native shell timeout behavior](opencode.md#config-and-plugin).

## New sessions

New session starts the session in the chosen folder on its host. It makes no worktree: agents create
one through OpenCode when a task needs it, and OpenCode decides where its folder goes.
A session row whose folder lies in a project's worktree offers **Remove worktree…**, which confirms
and calls `worktree.remove`; git's refusal of a changed checkout asks again before `force`. The
folder goes and its sessions stay. OpenCode neither refuses nor interrupts for a session running
there, and it makes worktrees on a detached HEAD, so their commits are on no branch and go with the
folder. The question therefore names the running sessions in the folder with their subagents, and
counts those commits (`git.worktree.unreachable`). **Keep as a branch** creates `kept-<sha>` through
`git.branch.checkout` first; a count that cannot be read is said, not taken as zero. Hoorse picks no
worktree folder and archives nothing with it. A session in a worktree opens as any other, and the
project lists fold it under its source project through `worktree.list` (`packages/client/src/opencode/project-worktrees.ts`).

Create sends the model the form resolved without reading the host's catalog again when the read
that listed it as enabled is under a minute old at the request (`MODEL_VERIFICATION_MS`); an older
or missing read is repeated first, because a host can drop a model between the form and Create. The
form passes the read's time, not a verdict: Create waits for the preferences save before making
its request. The re-read is a plugin call: on a folder whose Location went cold it waits for
activation before `session.create`, which never waits itself
([cold activation](opencode.md#cold-location-activation)).

The optional New session title goes to native `session.create`, trimmed. Pressing Create fixes the
host, folder, title and model it creates with and holds the form until the attempt settles,
including the preferences save before it. Every launcher on a host shares one prompt draft, so the
press also starts the draft's send: its text, files and message ID are fixed then, and the
preferences save runs inside the send. Edits made meanwhile stay in the draft for the next send,
and other launchers' Create waits, with its reason, until the send settles. A created session clears the title; a failed create keeps it for the retry.
OpenCode keeps a title given at creation and skips its own title request for that session. Send
none when the field is blank: OpenCode stores a blank title as given and then never names the
session from its first prompt. OpenCode sets no length limit.

## Delegation

hoorse-oc-plugin (oc-plugin) wraps the native `subagent` tool under the same name, and ordinary calls
continue through its captured executor. A child runs on its parent's host. OpenCode always returns
immediately and reports each idle period to the parent, including later prompts and scheduled
resumes. Restart recovery and undelivered-report replay require native `serve --service`, the
[shared hosting target](opencode.md#service-hosting). Coordination watchers belong to the plugin
process, so Location eviction releases folder hooks without abandoning their receipts. The
[plugin ownership boundary](architecture.md#owners) defines explicit shutdown and the native exit
limits.

Use `subagent` to create or continue a child. `subagent_send` can steer, queue, or answer an
eligible question. `subagent_list` and `subagent_status` inspect descendants; `subagent_wait`
waits for a group or an authorized child. `subagent_cancel` interrupts the descendant tree
without deleting its history. `models` (OpenCode's `tools.opencode.models`) lists the models a child can use.
Only `subagent_wait` and `subagent_status` are listed in the Code Mode catalog; an agent finds
`subagent_list`, `subagent_cancel`, `subagent_archive` and `peer_status` with
`search({ namespace: "delegation" })` ([why](../packages/oc-plugin/README.md#delegation-tools)).

Permissions and human-only forms stay with the human; see [permissions](permissions.md).
Depth counts native ancestors.
Configure Agents and the depth limit through [OpenCode](opencode.md#agents).

When a delegated worker needs a parent decision, it uses the native question tool with a concise
question and options. The child waits on the form while the parent receives a notice and decides
whether to answer or escalate to the human. The child tool description asks its delegation parent;
the top-level description stays unchanged and asks the human. A child has no Work tools
(`needs_user`, `edit_work_items`): the [Work card](work-card.md#agent-guidance) belongs to the root, so a
child that needs the user asks through the question tool, and its parent links the pull requests it
opens. A child without the `subagent` tool (one at the depth limit) has no `subagent_send` either; it
keeps `peer_send` for replying to a peer and the question tool for asking its parent. Use `BLOCKED: <what>` for non-form blockers; that report ends the turn. See
[archive and automatic archive](#archive-and-automatic-archive) when planning to reuse a finished child.

Every delegated child surfaces pending questions and permissions as deduplicated attention notices
in the parent. A notice identifies the child and its title; a question notice includes the form ID
and bounded fields and options, and guides the parent to `subagent_send` for eligible questions.
Permissions and human-only forms require the human: inform them and never approve on their behalf.
Open the session holding the request when human action is needed.

`subagent` returns the child's ID with `status: "running"`; `subagent_wait` can return
`status: "pending-input"` with `pendingInput` details. The child stays alive. Answer an eligible
question with `subagent_send({ sessionID, formID, requestSessionID, answer: { fieldKey: optionValue } })`,
using the delegated root's `sessionID`, the actual form's `formID`, the notice's `requestSessionID`
and an array for a field of type `multiselect` (including a single-select field with
`maxItems: 1`). Use the field keys and option values shown in the form. The plugin routes the
reply to the descendant that owns the form;
`requestSessionID` names where a human can open it, not the target for `subagent_send`. Truncated
notices are marked; fetch the complete native form with `subagent_status({ sessionID, formID })`
before answering, using the same delegated root.

Completion and input notices wake an idle parent. Use wait/status when a group's results are
needed now or for a pending question; otherwise rely on the native report.
The closed launch schema declares the native fields plus `group`. Native input repair strips other
arguments, including retired ones. A group wait does not suppress reports.

Native OpenCode owns every report. The plugin has no completion ledger or foreground executor
and emits no separate quota-recovery notice. A report can carry `state="running"` when the child has
background jobs or descendants still working. Wait for its later report rather than treating the
partial answer as finished.

A child whose report is a Claude usage-limit error ("All accounts are spent; retry in N seconds")
resumes automatically once accounts recover; do not replace or re-prompt it, and check it with
`subagent_wait`/`subagent_status`. The configured recovery policy and attempt budget still apply
([quota recovery](accounts.md)). OpenCode does not count automations as running background work:
its initial report is `state="error"` with the usage-limit failure and retry countdown.
It does not include the buffered automatic-resume deadline. The later recovery idle produces
another native report.

A parent on Claude would spend a turn on that report only to hit the same limit. While the
refusal names a reset, the parent's first step keeps such `state="error"` reports in plugin storage, schedules
one native automation at the reset plus buffer and jitter, removes them from the inbox, and
interrupts the run before the model is called (`delegation/pool-hold.ts`). Reports of other
children in the same cooldown fold into that wake. Any other report (a recovered child's) and any
earlier run of the parent, a user prompt included, take the held reports along; the subagent
reports that arrived after them step out of the inbox and return behind them, so a child's completion never comes
before its own earlier failure. Each step is ordered so a failed write, removal or
automation leaves the reports in the inbox, or in the store and under the wake when they cannot be put back. The interrupt records an `interrupted` idle without an
error, which Hoorse does not draw and which is never pushed. A parent with its own pending
Claude recovery is not held.

Resolved notices withdraw from the inbox; an already delivered transcript remains historical.
Attention mirrors an underlying request and does not itself hold completion or automatic archive.
The coordinator survives folder unload. After a service restart, the parent's next activity
re-arms observation and reconciles pending results; there is no new background scheduler.

After resolving input, use `subagent_wait({ sessionID })` and `subagent_status` when you need the
result immediately. These tools retain the composite pending-input and descendant view: native
`session.wait` alone covers one execution loop. Settlement uses the `subtree-v1` contract over
native descendants. A snapshot describes the tree at observation time; new input
can arrive later. Do not create another child to retry ambiguous admission.

See [src/delegation/tools.ts](../packages/oc-plugin/src/delegation/tools.ts) and
[src/delegation/wake.ts](../packages/oc-plugin/src/delegation/wake.ts).

## Archive and automatic archive

Every delegated child follows the same archive lifecycle. After a succeeded, failed or
interrupted child is idle for ten minutes, the plugin may archive it at its next pass, every two minutes. Every unarchived descendant
gets its own idle window. Running children, active native automations and pending forms,
permissions or inbox work remain protected. A child with no outcome or an unknown outcome is
unfinished and remains protected.

A follow-up to an automatically archived child revives it: `subagent` with its `sessionID`, or
`subagent_send`, unarchives the child and runs. A child archived explicitly stays archived and
refuses a follow-up. An older plugin's `permanent` flag on a stored edge is ignored; the child
follows the same lifecycle.

Automatic archive refreshes eligibility after slow edge-history awaits and before native
mutation. OpenCode has no conditional archive or shared native schedule-admission transaction.
A schedule can still arrive between the final read and write; the guards are not atomic and
promise no bound on that gap. Usage-limit automatic resume creates its schedule at failure.
Rescheduling happens during execution, whose completion starts a fresh ten-minute idle window.

Background cleanup shares preliminary reads only within a pass and persists its cursor across
reloads. Private admission budgets defer work to later passes, and large trees accumulate work
credits for an isolated fresh attempt, so the work budget is amortized rather than a hard
per-pass ceiling. It does not cap total RPCs or elapsed time. Complete native catalog and
edge-history reads remain prerequisites. Final archive guards always read fresh state.

A manual archive also cancels the tree's background jobs, or one would wake its archived session when
it ended ([how](../packages/oc-plugin/README.md)). Automatic archive never takes a session with a
running job.

Archive preserves native session history and leaves checkout folders untouched. Archiving or deleting a
chat also clears its [pin](data-model.md#pins), from any client; unarchiving does not pin it again. Explicit
`subagent_archive` first inspects the descendant tree, then requires `expectedTreeRevision`
before interrupting and archiving it. OpenCode records no idle for a turn that a service shutdown
interrupted, and settles it only if restart recovery resumes the session. Explicit archive settles
such a session before archiving it: a synthetic input starts a run, and its first step drops that
input and interrupts the run before any model call (`delegation/settle-busy.ts`). Automatic archive
never takes a session that reads busy.

The app archives in two steps. `sessions.inspect_archive` returns the sessions that will stop
and an `expectedTreeRevision`. Archiving takes the whole descendant tree without asking; the
app asks only when running work in that tree would stop, or for the local-only recovery below.
`sessions.archive` takes that revision and refuses a changed tree. Raw native archive stays refused by the tunnel. A failed archive may have committed part of
the tree; inspect again before retrying. If the folder is missing, archive recovery requires
separate confirmation and retains every folder. Missing-folder pending-input reads stay unknown. A
tree inspection revision cannot confirm a recovery archive.

The app hides a row from the active tree as soon as Archive is chosen and keeps it hidden while the
inspection and commit run. An open session screen stays live until the host commits the archive, so
a declined confirmation or refusal does not leave the chat. A refused or declined archive restores
the session's previous archived state. If the host committed the archive but the reply failed, the
restored row lasts until the next catalog read reflects the archive.

Unarchive reopens the session in its existing folder. If that folder is gone, restore it manually
before retrying. [History](history.md#selection) opens an archived session read-only, with the same
Unarchive.

## Permanent deletion

Native `session.remove` owns recursive deletion of local descendants, including archived children.
Hoorse submits each selected root once and runs no client-side descendant loop. Top-level
forks, including Side chats, are outside that native
subtree. History owns [selection and confirmation](history.md#bulk-actions).

OpenCode deletes the root before walking its children, and HTTP cancellation interrupts that
walk. Retrying the missing root returns 404 without reaching surviving children. After admission,
the daemon keeps native DELETE independent of the app connection and explicit cancellation.
After three minutes the client receives a timeout saying deletion is still running and its
outcome is unknown; the native request continues. Graceful daemon close waits up to eight seconds
for admitted deletes and logs unfinished session IDs. A longer delete can be cut when the daemon
exits. This is not a durable job: daemon exit, native shutdown or native failure can still leave
a partial tree. Do not interpret a timeout, lost reply or missing root as proof of a completed
subtree.

A native deletion event or matching session-not-found read removes that ID from every demand lease,
including later updates from stale panes, tabs and selections. The removed pane keeps its existing
"Session not found" state; sibling sessions keep loading and receiving events. Tombstones last for
the host store's lifetime; reload reconciles against native again. A lookup of an ID someone
supplied, such as one pasted into Command Center, is a guess rather than a read of a session the
app follows: the store's `findSession` answers a miss with null and forgets nothing, so a session
created there later is found by the next lookup. A deletion the store already knows still answers
null. A missing parent does not remove its surviving children: the tree exposes that branch as a
root, and read acknowledgement stops at its nearest surviving ancestor. History lists orphan roots
with its default subagent filter, and their composer has no link to a missing parent.

## Presentation state

An answerable delegated question waits for its parent, so presentation treats the child as working
and its idle parent as Waiting rather than Needs You. The replica's `parentID` decides, as for
[notifications](notifications.md#daemon-sending): a root's question is human input at once, and a
session the replica does not hold yet keeps its questions as human input until it does. Quiet
helpers created by older versions remain native roots. Keep all forms in the native store for form
viewing, settlement and archive checks.

A nested child's failure marks its parent Failed in the app, but does not send a phone or desktop
notification or add to the dock badge ([notifications](notifications.md#daemon-sending)).
A child that is not nested can show the failure from its own unread. A failed child outranks work in flight on its parent's row; the parent's own input or usage limit outranks it.

The composer's "Back to <parent>" pill uses the child's native `parentID`. A native parent can
be active or archived; an active-only catalog cannot establish that it is missing.

Confirmed Claude pool exhaustion shows Usage limited in amber while OpenCode retains its failed
outcome. Pending input and active execution keep precedence. OpenCode omits the failure cause
from its session catalog, so unopened rows recover the latest native idle marker rather
than storing a second outcome. Retry time is anchored to that marker; reopening never starts a
new wait. A subagent report records its delivery time, not the child's terminal time, so it leaves
the retry time unknown.

A chat shows one usage-limit warning per outage. Until the reported reset passes, later refusals
in that chat fold into the first warning: each subagent's report wakes its parent, and each wake
can be refused again. The session's own warning replaces a subagent's, because only it can show the
reset time; a subagent report's delivery time still bounds the group. A message you send or a
successful turn starts a new group. The plugin's recovery schedule resumes the work after the reset
([Claude pool](accounts.md#claude-pool)); without one, send a message to try again.

Unread belongs to the root a child nests under; see [unread](data-model.md#unread).
Side chat observation calls back through the persistent control folder so removing the original
session folder cannot strand lifecycle reconciliation.
