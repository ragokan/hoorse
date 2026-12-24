# Side panel

A panel scope is the exact `{ serverId, directory, sessionID }` triple; folder screens use
`sessionID: null`. Use `panelScopeKey` for identity. Do not collapse sessions that share a folder
into one saved panel. `directory` is the folder identity's key (the native Location's spelling,
see [data model](data-model.md#storage-owners)); keep `nativeDirectory` separately for OpenCode
addressing, as an inherited scope can differ from it.

Keep the session shell mounted while canonical folder identity loads. Show the native transcript
and composer during that lookup; defer panel work until the canonical scope is known.
Changing ancestors or keys when the scope arrives loses open menus and editing focus.

## Column or sheet

| Space beside navigation | Presentation                                          |
| ----------------------- | ----------------------------------------------------- |
| 720 and up              | Column beside the whole content, including its header |
| Below 720               | Sheet                                                 |

Place `SidePanelToggle` in the owning screen's header. Omit it when the screen suppresses the panel.

The column owns its native top safe area; its chat header is a sibling. Keep horizontal
safe areas at `WindowLayoutSurface` and let the shared sheet own compact geometry.
`WindowChromeSafeArea` reserves desktop controls and does not handle the native status bar, so
the column, and the focus-mode bar that replaces the chat header, pad the top inset themselves,
like the header. On an iPad or an Android tablet, the status bar
takes every touch above it.

The column defaults to 400 points. Clamp it in the measured space beside
[docked navigation](mobile-panels.md), keeping at least 320 points for the panel and 400 for content.

Keep visibility gated on hydration and route focus. A root-hosted sheet from a hidden route
would cover the destination. Switching to a column removes the old sheet body,
even while its closing animation continues.

A sheet that is up when the window crosses into column width becomes the open column, and
crossing back shows the sheet again while that column is still open; a column you opened yourself
stays hidden. On owner unmount, remove the departing sheet from the modal queue even if rotation
has already dropped its native handle. A stale entry can reappear on the next layout as a blank
sheet that ignores Back and the backdrop. See [bottom sheet lifetime](floating-panels.md#bottom-sheet-lifetime).

Focus mode hides the column while retaining its open flag. Revealing the column leaves focus
mode. The sheet has its own memory-only open flag and does not change focus mode.

## Tabs

Folder panels host Files and file tabs. Session panels also host session and Side chat tabs
with the normal conversation content.

Files and Git are the fixed tabs, in that order, in every folder and session panel. Git sits
directly after Files, is never hidden or closable, and shows the repository view (changes, commits,
branch) for the scope folder; outside a repository it says "Not a Git repository". A session panel
has a further fixed tab, Work, after Git and before the closable tabs, while its session has
something to show; it carries the count of needs, and a Work tab that disappears while selected
falls back to Files. Folder panels have no Work tab. Its content is the [Work card](work-card.md).
The composer changes pill and Repository rows focus the Git tab rather than adding a tab, and Git
reads only while it is selected, so an unselected or never-opened tab starts no Git reads. Targets
select an existing resource when possible. A preview open replaces
the previous preview.

The strip scrolls horizontally. A tab that becomes selected, or is opened or pressed again, comes
fully into view and the strip moves no further than that. It comes into view again as its own title
or badge widens it, so a new side chat keeps its close control when its name arrives, until you
scroll the strip yourself (a drag or a wheel). Nothing else scrolls it (a close, a reorder, a hover,
another tab's title or badge, a panel resize), so your scroll stays until the next selection. A
hidden strip catches up when it shows. The scroll is animated in a strip already on screen, and
immediate in one that is appearing or with Reduce Motion (`Tabs` in
`packages/app/src/ui/controls/tabs.tsx`). A close control the strip's edge cuts still takes a press
on the part that shows.

Use the same file actions in the tab context menu, the sheet header, Markdown links and Files.
File operations use the path's host. Offer Finder and system-default-app actions only on desktop
and only after verifying by server ID that the path's host is the app's own daemon.

Filter Files with OpenCode's `fs.find`, which the daemon reads through the admitted bridge
(`nativeFolderFind` in `packages/server/src/server/session/server-control/server-control-session.ts`).
It searches the whole folder, skips Git-ignored paths and returns hidden entries; Show hidden files
decides whether the results show them. Its fuzzy ranking can return loose matches after the good
ones. A file link that names an exact path inside the folder still opens when Git ignores it.
Each query returns at most 100 matches. Tell users when the results reach that limit.

Keep expansion state separate from the filter. Reveal in Files selects the Files tab in the
owning panel scope, clears its filter and loads the target's ancestors before selecting the row
and scrolling it into view.
A missing target must not expand a guessed path.

The tree lists each directory with OpenCode's `fs.list`, which the daemon reads through the
admitted bridge call. It has names and kinds only, so the tree
sorts folders first, then by name. OpenCode leaves symlinks out; the daemon adds back the ones that
resolve inside the folder, such as `AGENTS.md -> CLAUDE.md`. The daemon refuses to list the home
folder or the disk root: a native read there starts an OpenCode Location, with its watcher and MCP
servers. A Markdown link outside the folder therefore offers its actions without checking that the
path exists. See `packages/server/src/server/file-explorer/native-list.ts`.
A press on a path without a trailing slash asks the host to list it first (`isDirectory` in `packages/app/src/app/core-hosts.ts`),
except from a session whose folder is the home folder or the disk root: there the link opens as a file, and the daemon
is not asked for a listing it would refuse and log as an error.

Keep display-safe names separate from raw file paths. File actions and copied paths must retain
the original bytes; [Markdown](markdown-renderer.md) describes hidden-character rendering.

## One opener

Pass the owning scope and resource target to `openInSidePanel`; callers do not choose a column or sheet.
The opener selects it and reveals the current presentation. Side chat and temporary
question opens focus the panel; file lookups preserve focus.

The header's side-panel button is not an opener: on the phone it shows the sheet on the Work tab, whichever
tab was last used (`pressSidePanelToggle`; a session without a Work tab keeps its tab, folders have none),
because Work is what someone opening the panel from the chat header is looking for. Every opener keeps the
tab it names, and the column's button keeps the tab the column had.

The Subagents pill uses the sidebar's current filtered/grouped tree. A child behind an expandable
ancestor opens in the main conversation and selects that row. A child outside that tree opens in
the parent's side panel instead. A session tab always names a session on the panel's own host.

Domain owners supply data demand, lifecycle work, and creation and failure handling. Use the same
session-owner action for New Side chat in the column and sheet. The panel shell and tab strip own
no execution and make no native calls.

A route that names a hidden session (a notification tap, a deep link) opens the visible chat above
it with that session as a tab (`hiddenAncestor`). Above is its parent, or the chat whose annotation
lists it as a Side chat, never `fork.sessionID`: a Side chat of a Side chat is forked from the middle
one and listed by the route's chat.

## Closing

`onCloseTab(tab)` returns `false` on cancellation and throws on failure. Failure keeps the tab
and a visible error. Side chat close controls are disabled without that owner
callback. Fixed tabs cannot close;
their keyboard close action hides the panel. Ordinary session tabs close locally without
archiving; Side chat tabs use the owner's guarded archive flow.

A session tab whose session the host does not have, such as a child removed while its row was
open, reads "Session not found" as the page does, and offers Close beside Open History; the page
has no tab and offers History only. "Host disconnected." is the composer notice for a session that
is still there while its host is not, and never stands in for a missing one.

Keyboard close must honor the same owner callback's cancellation result. Side-chat helpers use plugin archive
inspection/revision checks; they do not use raw native archive. Temporary `/btw`
answers are memory-only requests, discarded and aborted on close. Read
[session lifecycle](agent-lifecycle.md) for execution ownership.

## Retention

Keep the active tab and the most recent retained tabs, up to the shared limit of three. Keep keyed roots in stable sibling order even when LRU order changes. Hidden
native content uses [retained-panel constraints](mobile-panels.md#native-retention).

Retention does not imply active I/O. Slots receive `active`; gate polling, demand and timers
through it or `useRetainedPanelActive`. Transcript reading-position behavior
belongs to the [stream](agent-stream-disclosure.md).

A file tab is read-only. A Markdown file opens on its rendered Preview, or on Source for a line
link or a file over the [preview budget](markdown-renderer.md#code-viewer); each later line link
switches it to Source. Other text, including HTML, shows as source in the
[code viewer](markdown-renderer.md#code-viewer); images open in a zoomable preview.
A change on disk reaches the tab through its [file subscription](file-observation.md#open-files)
and keeps the scroll position.

Within a mounted file tab, mount Preview and Source on first use and keep each view's scroll
position when switching. Keep the hidden preview on its last shown text so a change on disk does
not reparse Markdown until Preview shows again.

## Appearance

Current host routes use the stack's ordinary appearance boundary; the folder screen has no
`screenOwnedAppearance` exemption. Do not promise retained contents survive every theme change.

## Focus

Panel focus is memory state, separate from tab selection and route focus. Do not infer
notification focus from this state: focused-session heartbeat integration is described in
[notifications](notifications.md).

When the column stops showing while its text input holds the keyboard, whatever hid it, the
composer takes the keyboard in that commit. A hidden native input stays the first responder and the
composer focuses for a pane change a frame later; without the handoff, the first keys typed after
Ctrl+backtick went to the hidden input. Remember whether the column had pane focus when it hid,
even if the composer takes the keyboard before the handoff runs. Restore that pane focus when
the column next shows. A sheet is an overlay, and its registration restores focus.

Keyboard ownership and focus arbitration are in
[keyboard shortcuts](keyboard-shortcuts.md#side-panel-keys).

## The sheet

The sheet opens at 65 % of the window, whichever tab shows, and a drag on its top (the handle and the tab row)
takes it to 92 % for a long tree or a diff. The Git tab's commit box and a few changed files fit at 65 %; the
list scrolls above the commit box. The panel is as tall as the 92 % detent even when it rests lower, so the body pads its bottom by
the part that hangs below the visible sheet (`useSheetHiddenBottom`), as every scroller in such a sheet does. It pads the
safe area too, except under a session or a side chat, whose composer clears it itself.

The tab row is the sheet's header: it names the open panel, so the sheet has no title row. The active tab's
actions (an open file's "…") and the close X sit at its end, as 28 pt boxes whose press areas reach 44 pt
vertically, like the "+". Tabs inside the sheet follow the phone's density, not the column's: a 32 pt toolbar
button keeps a 44 pt press area, an empty state that has no next step is one line, and a form starts small and
grows (the Git commit message starts at two lines). Gate that on the sheet presentation (`inSheet()` in
`packages/app/src/features/git/shared.ts`), not on the touch sizing: the column on an iPad is touch-sized and
keeps its controls.

The header owns dragging and content panning is off, so code viewer touches stay with their surface.
The sheet stands on the keyboard, so its content does not lift for it again
([context across sheets](floating-panels.md#context-across-sheets)).

## Stored state

Open Side chats belong to the parent session's host annotations. Opening one adds its fork ID;
closing archives it through the guarded archive flow and removes it. While a parent lists it, the
fork has no row in the sidebar, History or search: the sidebar tree hides it along with its
subagents. The Side chat's own Subagents track still lists them:
`useSubagents` projects its tree with `keepSideChats`. A closed Side chat is an ordinary archived
session and can appear in History's archived list. Restoring it outside the panel does not add the
tab back. Native archive or deletion
elsewhere also removes the tab. Every device restores and follows that host list, including
read-only clients. Panel visibility and selection remain local; incoming tabs do not take focus.

Local panel state holds file and ordinary session tabs,
active/preview selection, column open flag and fixed-tab state, keyed by the exact scope. Git is a
fixed tab, not a saved closable tab; Work visibility is memory state.
Width is global. Sheet visibility, focus and temporary question tabs are memory-only. Side chat targets are restored from the host rather than this local storage.
Persistence is in `packages/app/src/app/panels/side-panel-store.ts`. Do not add readers for retired layouts.

A tab this build cannot read, such as a kind a newer build added, stays out of the panel and goes
back to storage unchanged on the next save. Rejecting it makes the reader delete the whole key,
which resets every folder's panels and the width after a downgrade.
