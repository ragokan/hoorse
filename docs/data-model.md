# Data model

OpenCode's database is the durable session store. Use its public API and plugin storage;
do not create a Hoorse session database or read native tables from the daemon. OpenCode owns
its schema and migrations. Hoorse does not import legacy agent records.

## Storage owners

| Owner                                | Data                                                                                                                                                  |
| ------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| OpenCode                             | Sessions, messages, titles, projects, worktrees, credentials, automations and viewed watermarks                                                       |
| OpenCode config                      | Agents, models, MCP definitions, instructions and runtime flags; see [OpenCode](opencode.md)                                                          |
| hoorse-oc-plugin (oc-plugin) storage | Host policy, accounts, delegation edges and links, Side chat reverse references, MCP choices/names, git receipts, hidden projects and plugin problems |
| Session metadata                     | The plugin's presentation annotations and the Work record                                                                                             |
| SQLite marks sidecar                 | Pin ranks and explicit Done acknowledgements per OpenCode database                                                                                    |
| Hoorse daemon files                  | Admission/config, daemon identity, push tokens, uploads, logs and managed-service ownership                                                           |
| Device storage                       | Saved hosts, UI state, composer drafts, new-session preferences and the [host cache](timeline-sync.md#persisted-cache); addresses include the host    |

Plugin storage is in OpenCode's DB under the plugin ID. Folder identity is not uniform across
these boundaries: native Locations retain their reported directory, and so does the app's folder
identity, which reads them (`location.get`), so a symlink and its target are separate folders in
panels and the sidebar; folder-scoped plugin data uses realpath so symlink aliases share policy.
Native has no real path for a subfolder, only for its checkout root. Keep the lexical directory
for native event demand.

## Plugin storage

Preserve plugin storage with the native database. Quota caches retain their last successful
observation and identity. Claude ownership and in-place homes are described in [accounts](accounts.md).

Open Side chats live in session metadata; plugin storage holds reverse references for cleanup.
See [Side chat state](side-panel.md#stored-state) and [problem retention](diagnostics-log.md) for their recovery boundaries.

Projects remain native records, listed as OpenCode lists them: Hoorse prunes none. OpenCode's own
sweep archives a non-global project whose canonical folder and recorded worktrees are all gone (a
surviving linked worktree keeps it), and `/api/project` omits archived rows. The sweep runs when OpenCode
starts and hourly, and skips a project updated or used in the last hour, so a deleted folder stays
listed for up to about two hours; opening the folder again unarchives the project. The sweep never edits
`sandboxes`: 2.6 writes none itself (only a database migrated from OpenCode 1 holds any), and a recorded
worktree is a row of `GET /api/worktree` (a bare array in 2.6, not a `{ data }` wrapper like the
session and file routes) that OpenCode drops when a refresh finds its folder gone. The app folds the listed rows with the same canonical path on one host. Git initialization, a rewritten root or a
remote change can leave several native IDs for that path. The directory identifies the displayed
folder. It represents a Git row before a non-Git row, then prefers latest activity, latest update,
and a stable ID tie-break. Do not resolve a native Location to rank catalog rows: even a GET can
activate a project. The catalog starts no Git processes. The global row never folds, and native
session and project IDs are unchanged.

The representative's name, custom icon and color each win when set; another listed ID can supply
an unset field, newest native edit first (then activity and ID). Sets go to the current
representative and verify the folded value. A mismatch keeps the draft open and requires another
explicit Save; an automatic write could overwrite a later confirmed edit. Clears go to
every alias in the fresh projected family so an inherited value cannot reappear. The native
fallback list is for display, not write membership. A clear checks the projected rows before
reporting success; an explicit retry clears only remaining values. Both use the existing per-ID
native update through the plugin. The writes are not a transaction. The fold makes no writes and
does not add plugin storage. Hide writes the representative. One hidden alias hides the folder;
restore clears only the listed IDs still hidden and rechecks flags against the current family.
When there are no hidden flags, Open project does not need the projected list.
Settings links still resolve listed aliases. History's Folder filter keeps its host/directory key.

Archived or omitted rows are outside project lists. Their names, icons, hidden flags
and Settings links do not carry forward to a listed row, and edits leave those rows alone. If an
old ID returns to the list, it participates in the fold again.

Two kinds of project stay out of Hoorse's project lists (New session's picker, Settings › Projects, the
MCP project choices, Add project's suggestions, the sidebar's rows and the folders Command Center lists by
project). Their sessions stay in History and Command Center search, a folder with sessions stays in
Command Center by those sessions, and their folders still open. OpenCode has no hide: `project.update`
cannot set `time.archived`, which only its sweep sets for projects whose folders are gone, and 2.6.0's
`scratch-*` projects are its own projectless sessions, left out of `project.list` already.

- **Hidden** is the user's choice. `projects.hide` keeps the IDs in plugin storage (`projects/hidden`),
  so every device of a host reads the same set. Hide is in Settings › Projects; Show is under Hidden
  projects there, and opening a hidden project's folder restores it.
- **Throwaway** is the host's call, since paths are host paths. `projects.list` marks a row `temporary`
  when its canonical directory is inside a temp root (`/tmp`, `/private`, `/var` and the host process's
  `$TMPDIR`, each also by its real path) or has a whole segment named `tmp`, `.tmp`, `temp` or `.temp`
  in any case. Nothing stores the mark and nothing undoes it. A root that holds the home folder is
  dropped and, under the home folder, only the segments below it count, so a home on `/var` or a user
  named `temp` hides nothing; a `~/tmpwork` stays visible. The daemon sets the same mark (the plugin's
  `markTemporaryProjects`, in `src/projects/projection.ts`, which the daemon imports) on every project list it hands the app: the native
  `/api/project` fallback the app reads when the plugin is slow, and the plugin's own `projects.list`, so a
  plugin that predates the mark is covered too.
- **Icons** are OpenCode's: it finds a project's icon when it loads the project and lists it as
  `icon.url`; the plugin adds none. Its search stops four folders down, so Hoorse's own favicon is linked
  at `packages/app/assets/favicon.png`. Every checkout of a repository (clone or worktree) is one
  project with one icon. OpenCode searches the canonical checkout first; only when that has no icon
  does it take one from the checkout it is loading, and it clears the icon when neither has one. So a
  canonical checkout without an icon that another checkout has makes the icon come and go with
  whichever checkout OpenCode loaded last (2.6.4). Keep the canonical checkout current, or pick the
  image in Settings › Projects: OpenCode never clears a picked image.
- **No probing.** `projects.list` is read at every app start and connect, and it stats no folder. It
  used to stat every project folder and sandbox and read the worktrees of every git project whose
  folder was gone, one await after another; a busy OpenCode (about ten running sessions) answers each
  await in tens to hundreds of milliseconds, so a read took 10 to 14 s. Leave the pruning to OpenCode's
  sweep. The plugin keeps only the temp roots it marks with, for 60 seconds.

The sidebar also hides session-folder groups only after identity confirms absence. It keeps folders
with running, retrying, usage-limited, unseen, unknown-status or human-actionable sessions visible,
and keeps daemon-listed
projects whose surviving sandbox or other inspection retained them. History and command-center
session data are unchanged. Folder identities are rechecked on focus after a 60-second quiet
interval; scoped folder events refresh only their own folder, avoiding event-driven fan-out.

A worktree belongs to its source project. OpenCode keys a project by directory, with no
`vcs`, when it cannot read a linked worktree's Git metadata, for instance after its source
repository was moved or removed. Raw native reads still list that folder. The app's
`readProjects` projection drops such a project when exactly one other project recorded a
containing folder in OpenCode's `worktree` table, and adds that folder to the source's
`sandboxes`. Sessions in it group under the source project by directory. Historical IDs of the
same source count as one owner. A worktree grouped under another folder does not become a
Settings or edit alias of that folder. New session reads the listed family's worktree inventories;
it drops a selection only after a complete successful read. The worktree rows come from
OpenCode's database, so any worktree root works and the fold survives the source's removal. It
costs one native read per Git project; `packages/app/src/projects/read.ts` memoizes them.

A worktree OpenCode never recorded stays a project while its folder exists; once the folder is
gone, OpenCode's hourly sweep archives it after an hour idle. A removed row ends the fold the same
way. A folder that two projects recorded stays listed, unless one project's read failed, and then
it folds into the other. A plain folder later created at a recorded worktree's path folds into the
project that recorded it. Session grouping and the New-session form compare a folder exactly as
given with the recorded resolved path, so a symlinked path can miss. A source project's own name
replaces the worktree's folder name in session rows. See
[the fold](../packages/client/src/opencode/project-worktrees.ts).

Old plugin worktree lifecycle records are not loaded or migrated. OpenCode's worktree rows and
project start commands remain native data.

Credentials stay in native credential storage or account homes. Do not put secrets into plugin
records that a catalog or diagnostic can expose.

## Session annotations

Versioned records in `metadata["opencode-improved"]` carry an owner `sessionID`, revision,
open Side chats and manual unread. Stored background marks and delegation parent claims from
older versions are ignored. Native ancestry, archive state and transcripts are unchanged; former quiet
helpers were native roots and remain independent sessions.

Use `annotations.apply` for edits. Native metadata PATCH replaces the whole object, so the
plugin serializes read/modify/write, preserves other keys and checks revisions. Do not write
metadata from the app. Locks cover one OpenCode process; an independent standalone process
can race it.

OpenCode copies metadata into children and forks. Versioned annotation readers require the
owner ID to match the session; the first edit starts a record under the new owner. See the
[annotation contract](../packages/oc-plugin/src/annotations/record.ts) and
[serialized edits](../packages/oc-plugin/src/annotations/register.ts).

## Work record

`metadata["opencode-improved.work"]` holds the links and open `needs_user` items of the
[Work card](work-card.md), in a record of its own so an older plugin's annotation writes keep it
and a work write keeps the annotations. It follows the annotation ownership rules: the owner
`sessionID` must match, so a copy in a child or a fork reads as empty, and a write bumps its own
revision. The writer takes the annotations lock. The reader drops entries it can't parse one at a
time. Only the plugin writes it; the app and the TUI dismiss a need through `annotations.apply`'s
`needs.resolve` op. A resolved item leaves `needs` and the record keeps who resolved it, the user or the agent, in `resolved`
(the newest 50; absent until one is, ignored by an older reader), so every device can say "Resolved by you". The text of an answer
is kept per session in device storage, not here ([Work card](work-card.md#attention)). Only a root session's record is read: a subagent's, if it holds one, stays in
the database unread. The types and the tolerant reader are in
[`work/shared.ts`](../packages/oc-plugin/src/work/shared.ts), which `@hoorse/protocol/work`
re-exports.

A link can carry `watch`, the events the plugin reports into the session. The poller's index of
watched items and its per-item state live in the plugin's own storage (`work/watch/v1/`,
`work/watch-state/v1/`), never in the record; the index is trimmed against the record. A plugin
older than watches rewrites the record without `watch`.

## Unread

Read state is OpenCode's, shared by every client: a session is unread while its idle time is past
its viewed watermark. `session.view` only moves the watermark forward, and the TUI and Desktop
read it from the root session alone, viewing the root when any family member is on screen. Hoorse
follows the same rule, so reading in any client reads it in the others. A nested child carries no
unread of its own, but still shows live Working and Needs You. A top-level fork or a surviving orphan is a root and keeps its unread. A malformed
parent cycle has one root, the most recently updated member.

The sidebar lists roots only and rolls each child's status up to its root's row. The dock and folder activity instead
use the presence of a native parent in the host catalog; a Side chat's own panel shows its
children even when the sidebar has no rows for them. See
[status.ts](../packages/app/src/core/model/status.ts). A parent's unread waits there while
its subtree still works; see [notifications](notifications.md#daemon-sending).

Native `session.view` cannot record a child's later idle time, so a nested child's failure has no
unread to carry it to the parent. The parent's row, status groups and History show Failed from the
child's own failed outcome instead, until the child is archived or runs again. That mark is display
only: the dock badge, folder activity and pushes never count it.

Native read state cannot go back to unread. Desktop keeps its Mark as unread on the device, so
Hoorse keeps its own as the manual annotation, which every Hoorse client sees. The marker counts
until the watermark passes the time it was set, so a later completion read in any client retires
it. Entering the session's route also clears it; refocusing the window or reconnecting does not.
See [read-session.ts](../packages/app/src/core/stores/read-session.ts).

## Done and Pins

oc-plugin keeps explicit Done acknowledgements and Pin ranks in its own SQLite file
under its data directory, scoped to the canonical OpenCode database. Marking a chat never
writes native session metadata or changes its activity time. The app reads a snapshot on
connection and applies revisioned row changes from OpenCode discovery. See
[protocol compatibility](protocol-compatibility.md#pins-and-done).

Done acknowledges one quiet, settled execution stay. Native execution, unread or pending
input invalidates that mark. A quiet, read session also ages to Done after 24 hours from its
last execution boundary.

The app shows Mark as done immediately and holds the optimistic mark until the marks event or
snapshot confirms it; a refused `marks.apply` clears it. A later marks event for that session
supersedes the optimistic mark.

### Pins

Every device sees the same pins for a host. At most 20 top-level chats can be pinned.
Move above and Move below choose a rank between neighbours in the merged list; only the
host of an existing pin can move it. Archiving or deleting a chat clears its marks.
Unarchiving does not restore them. A failed native read is not proof of deletion.

Hoorse no longer reads or writes `session-pins.json` and `session-done.json`. The old marks
are not imported; pin or acknowledge those chats again.

## Daemon files

Under `$HOORSE_HOME`: `config.json`, `server-id`, `push-tokens.json`,
`pending-completions.json` and `observed-completions.json` ([notifications](notifications.md#daemon-sending)),
`problem-log.json`, `usage-cache.sqlite` ([usage cache](../packages/app/src/features/usage/README.md#the-daemons-usage-cache): a deletable cache of usage readings) and `uploads/`; an `opencode-server/` left by older daemons is unread. `daemon.log` is the default log
path; config can select another. Runtime files include `hoorse.pid` and the per-run
`local-credential`. Private JSON writes use the existing
atomic-file helpers. A malformed config must be repaired; there is no old-format reader. A
`hosts.json` left by an older daemon is never read; delete it.

The daemon no longer reads `tool-thumbnails/` directories left by older versions. Its
`machine-icons/` cache holds up to 128 icons and 4 MiB and can be deleted at any time.

OpenCode's shared-service launch settings and registration live outside the daemon home, and
Hoorse never writes them.
Claude homes belong to cc-proxy, including adopted legacy paths. Never remove them as daemon
cleanup; see [accounts](accounts.md#claude-homes).
Do not treat a daemon-home backup as a backup of OpenCode sessions or credentials.
