# Work card

The Work card tells you what a session is waiting on and what it is working on, without scrolling
the transcript. It lists what needs you, the GitHub issues and pull requests the session works on,
and the state of its folder's repositories. The app draws it as a column, a popover, a side-panel
tab or a phone sheet. The TUI draws the same sections in its sidebar.

## Data

Two sources, kept apart:

- **The record** holds what an agent filed: links and open `needs_user` items, in
  `metadata["opencode-improved.work"]`. It is owned like the annotations and is written only by the
  plugin's serialized writer, never by the app. See [data model](data-model.md#work-record).
- **The state** is what `work.state` reads for a session: its links from GitHub and its folder's
  repositories from git. It is never stored. A failed read keeps the last value and marks it stale
  (the card's footer says "Out of date, trying again" when there is a value), and is read again after
  2 s, 4 s, 8 s, 15 s and 30 s. A session that was never read is asked again each time its card is
  observed, and an answer older than 30 s is read again when the chat is opened. A slow or failing
  read never takes the card away.

`work.state` and the tools run without `gh` or `git`: they answer with what they have or refuse
with a plain reason and never throw out of a handler. Trustme's OpenCode loads the same plugin and
has neither. The tools and the RPC are in the [plugin README](../packages/oc-plugin/README.md#work).

## Needs

A need is an open `needs_user` item, a pending question, form or permission of the session or one of
its native subagents, or the last run's error until the next prompt. Only `needs_user` items can be
dismissed; the others resolve where they live. A subagent's need shows with the subagent's title.

A need jumps to its row in the transcript. A pending question, form or permission of the card's own
session scrolls to the dock instead, and a subagent's opens that session. A `needs_user` call draws
as the Needs you block in place of a tool row, and a jump tints it for 1.2 s (not with Reduce Motion).
A `needs_user` call is never folded into a tool group.

The timeline owns the jump registry (`features/timeline/jump.ts`): a mounted stream registers
itself, and a jump to a session whose stream mounts later waits up to 3 s. `callID` is the tool
part's bare id, which the tool stores; the stream's own row id is `<messageID>:tool:<part id>`, and
the matcher takes both.

## Where it shows

The card is a column only while the transcript keeps 720 pt beside it (`WORK_MIN_TRANSCRIPT` in
`features/work/layout.ts`): the 240 pt card plus its 16 pt margins is 272 pt, so the content width
beside the sidebar must be at least 992 pt. Below that, the header's Work button opens a popover. The
button also hides and shows the column; see [Kept state](#kept-state).

| Situation                    | Placement                                                                |
| ---------------------------- | ------------------------------------------------------------------------ |
| Nothing to show              | No card, no button, no tab                                               |
| Phone, or any compact layout | The Work tab in the side-panel sheet, opened from the Agent actions menu |
| The side panel is showing    | The fixed Work tab, and no column or popover                             |
| Wide enough, not hidden      | The column beside the transcript                                         |
| Otherwise                    | The popover under the header's Work button                               |

The card scrolls inside its own area in every placement: it is a scroll view that shrinks to what its holder
leaves (the column's slot stops at the composer, the popover at the window's margin, the sheet and the tab at their
body), so a folder with many checkouts reaches its last row with the wheel, the trackpad or a finger.

The Work button carries the count of needs while the card is not on screen. On the phone the
side-panel toggle carries it. Work is a fixed tab of session panels after Files and Git; it is not
persisted, and a Work tab that disappears while selected falls back to Files. See
[side panel](side-panel.md#tabs).

## Kept state

The app keeps two things per session, on this device (NSH Storage, `@hoorse:work-card/session-state`,
`features/work/card-state.ts`): whether the user hid the column, and which Links rows are unfolded.
A refresh, a relaunch and a switch to another session and back restore them. They are not synced to
other devices or the daemon: the daemon has no per-session UI-state store, and device storage is where
the app keeps UI state ([data model](data-model.md#storage-owners)).

- A session with no saved choice follows the device's last choice (`@hoorse:work-card/card-hidden`,
  written by every press of the Work button), shown until one is made.
- The most recent 500 sessions are kept; the longest unchanged are dropped. A session left in its
  default state, with nothing unfolded, takes no space.
- Storage reads are asynchronous, so the shell draws no column, button or card until the saved state
  has landed (`workCardStateReady`). The first card drawn is in its saved state; there is no jump.
  Storage that is slow or fails must not hide the card: after 1.5 s it draws with the defaults, and a
  read that lands later still merges in.
- Not kept: an open popover and the phone sheet. They are transient overlays that any press outside
  closes. The side panel keeps its own open state and active tab (Work included).
- Needs rows do not unfold and the Repository "more checkouts" row is not kept.

A Repository row focuses the Git tab on that checkout through `openRepository`
(`features/work/open-repository.ts`), which calls the git feature's own. A seam that declines falls
back to the branch's pull request.

A repository lists its other worktrees under it, never as checkouts of their own: a folder that holds
checkouts shows each main repository once, and the session's own repository (or the worktree the chat
is in) shows the rest of its worktrees under its rows. The first 3 show, with "N more worktrees"
unfolding the rest (the plugin sends at most 16: the ones with uncommitted files or unpushed commits
first, then the most recently used, and the count says how many exist). A worktree row is its folder's
name, its files and ahead marks, and its branch when that differs from the name. A main repository whose
worktrees have work shows even when it is clean itself. The fields (`worktrees`, `worktreeList`) are
optional: an older app ignores them, and an older plugin's answer, with every worktree a checkout of its
own, still draws.

## Attention

A session with an open `needs_user` item shows as `needs_input` in the sidebar, like a pending
question (`workNeedsUser` in `core/model/status.ts`). The daemon also pushes once per new item of a
root session, never for a subagent's; see [notifications](notifications.md#needs-you).

## Watches

`work_link` takes a `watch`: the events the plugin reports into the session while it runs. A pull
request takes `checks`, `review`, `comment`, `merge` and `close`, an issue `comment` and `close`. The
set sits on the link in the record. One poller per process, on the service that owns it, reads every
watched item with one `gh api graphql` per repository a minute and says nothing about what was already
true when the watch began. It reads nothing while `gh` is missing or signed out. A link's unfolded
details show its set as a Watching row.

A change reaches the session as one synthetic message, at most one per item every 5 minutes. It
queues behind a running turn, wakes an idle session and never interrupts one. The text is fixed and
holds only what GitHub reported (logins and check names are sanitised; titles, comment bodies and
branch names never appear). It says it is not from the user and approves nothing, and it is an
automatic input, so it never renews Claude's auto-resume budget.

A merge, a close, or ten readings that never find the item end the watch and clear it from the
record. A session that is archived or gone loses its watches, and unarchiving does not resume them:
the agent calls `work_link` again. At most 10 items per session and 100 per host are watched; the
plugin's storage keeps an index of them, which the writer sets before it writes the record and the
poller trims against it.

## Agent guidance

The Work tools and their guidance belong to root sessions. A subagent's context, compaction and generate
requests drop `needs_user`, `needs_user_done`, `work_link` and `work_unlink` (`work/root-only.ts`
reads the session's `parentID` in a `session.hook`), so the model neither sees them nor can force a call:
OpenCode refuses a tool its request left out. A subagent that needs the user asks its parent with the
question tool or raises a permission, and the root links the pull requests its subagents open or push to.
The guidance below follows from that, since it is added only to requests that still have `needs_user`. A
session lookup that fails hides the tools, because the card is the root's.

A tool's description says what it does, and an agent reads it only when it already means to call the
tool. When to call `needs_user` and `work_link`, and when to watch, is in the system prompt
(`work/guidance.ts`), added only for sessions that have the tools, to context and compaction
requests alike, and never to title or generate requests. The text is one constant, and compaction
carries it where context does: OpenCode's background summary is the main turn's request plus one
message, and it reads the main turn's prompt cache only while the prefix is the same bytes. Without
it on compaction, each summary re-read the whole conversation and the session waited on it.
`claude-agent` builds its instructions from `system` before plugin hooks run, so for it the plugin
prepends the text to `claudeCodeInstructions`.

The same hooks add one more line, "Tasks (todowrite): Keep task items short and plain. Update
regularly.", to every request that has OpenCode's `todowrite` tool, subagents included, after the Work
block when both apply. The tool is off by default (`experimental.todo`).

## TUI

The sidebar draws Needs you, Links and Repository above Usage. Rows are 36 columns wide: the host's
sidebar is 42 with its padding and scrollbar. Clicking a `needs_user` need of this session opens a
dialog, where `d` dismisses it and `esc` closes. The attention sound plays only for `needs_user`
items that appear after the sidebar opened.
