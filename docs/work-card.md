# Work card

The Work card tells you what a session is waiting on, what it is working on and what is scheduled for it,
without scrolling the transcript. It lists what needs your attention, the GitHub issues and pull requests the
session works on, the automations that concern it (timers, wake-ups, crons) and the state of its folder's
repositories; as a column and on a phone it also lists the session's tasks. The app draws it as a column, a popover, a
side-panel tab or a phone sheet, with the sections in this order: Attention, Tasks, Automations, Links,
Repository. A section's title collapses and expands it, as a sidebar status group's header does: a chevron after the
title shows while hovered and while it is collapsed, and a collapsed section keeps its count or note. The TUI draws
Attention, Links and Repository in its sidebar.

## Data

Three sources, kept apart:

- **The record** holds what an agent filed: links and open `needs_user` items, in
  `metadata["opencode-improved.work"]`. It is owned like the annotations and is written only by the
  plugin's serialized writer, never by the app. See [data model](data-model.md#work-record).
- **The state** is what `work.state` reads for a session: its links from GitHub and its folder's
  repositories from git. It is never stored. A failed read keeps the last value and marks it stale
  (the card's footer says "Out of date, trying again" when there is a value), and is read again after
  2 s, 4 s, 8 s, 15 s and 30 s. A session that was never read is asked again each time its card is
  observed, and an answer older than 30 s is read again when the chat is opened. A slow or failing
  read never takes the card away.
- **The schedule** is the host's list of OpenCode automations, the one the Automations screen reads, filtered to
  the session. Hoorse and the plugin store none of it. See [Automations](#automations).

`work.state` and the tools run without `gh` or `git`: they answer with what they have or refuse
with a plain reason and never throw out of a handler. Trustme's OpenCode loads the same plugin and
has neither. The tools and the RPC are in the [plugin README](../packages/oc-plugin/README.md#work).
The composer's `#` list reuses the plugin's `gh` reads and repository scan through `work.search` and
`work.resolve`; see [composer triggers](composer-triggers.md#-issues-and-pull-requests).

## Attention

The section is called Attention. A need is an open `needs_user` item, a pending question, form or permission of the session, or the last
run's error until the next prompt. Only `needs_user` items can be dismissed; the others resolve where they
live. Only a root session has a card. It also lists what only the user can answer in its native
subagents (grandchildren included): a pending permission and a human-only form, under the subagent's
title. A question the plugin routes to the parent agent is not listed (the agent answers it, and an
escalation reaches the user as a form of the parent's own). A subagent's `needs_user` items and failed
runs are not listed: it files no item any more, and the parent agent gets its reports.

`needs_user` is for something the user really needs to read or do, and nothing else: a step only they can
take (a sign-in, a secret, a manual step) or a finding that changes their plan (a wrong premise, a risk, a
blocker ahead). It is quiet on purpose: an item shows in this section and in the transcript block, and
it adds no count to the Work button or the phone toggle, no sidebar status, no push and no sound. A
question, meaning a choice, a decision or a preference, goes to the question tool, which blocks the agent
and notifies; its pending state shows here too. An agent states an assumption it goes ahead on in its
reply. The tool IDs (`needs_user`, `needs_user_done`) and the record's `needs` key keep their names so
running sessions and saved records work; only the words people and agents read say Attention.

A need's row is its title (one line, ellipsized) and, under it, its message in muted text, two lines
at most with an ellipsis; a subagent's title or "Permission" is the last and smallest line. The message is
a `needs_user` item's `detail`, a permission's `message` and the description of the field a
question's title comes from, each with its line breaks folded into spaces. A need without one is the title
alone. The row grows with its lines and never goes under 44 pt on touch or 28 pt with a pointer. The full
text is in the transcript block the row jumps to.

An open `needs_user` item has two controls, in its row here and in its transcript block: Resolve (the ✓ on the card, a Resolve button on the block) and Answer.
Both need `session.write`, the permission that sends a prompt in that session, so a viewer sees neither; the block also hides them while the session takes no writes.
Resolving tells the agent: the plugin's `annotations.apply` handler (the app's and the TUI's dismiss both come through it) sends the session one note, "The user resolved: <title>",
through the same synthetic-message path as a [watch](#watches): once per item, for a root session, queued behind a running turn and waking an idle one, saying it is an automatic note that approves
nothing, and never renewing Claude's auto-resume budget. An item the agent clears with `needs_user_done` sends nothing.
Answer opens a one-field form (`AnswerDialog`, a sheet with the keyboard on a phone and a dialog elsewhere) and sends `Re: "<title>" — <text>` as the user's own prompt through OpenCode's prompt route, then
resolves the item with `answered: true`, so the message is the only thing the agent receives. The order matters: a prompt that fails leaves the item open and the error shows in the form.
A resolved block shows no buttons and says "Resolved by you", "Answered: <text>" or "Resolved". The record says who resolved: the plugin writes `resolved` (the newest 50, `{ id, by: "user" | "agent" }`),
the `annotations.apply` handler as the user and `needs_user_done` as the agent, so every device reads "Resolved by you" for the user's resolve or answer, "Resolved" for the agent's, and an older
plugin's record has no list (also "Resolved"). The answer's text is the one thing the record does not carry: the device that sent it says "Answered: <text>" from what it kept (`work-outcomes:<session>`,
the 50 newest, device storage), and it says "Resolved by you" at once, before the record arrives. The block reads the item's state from the record by the id in the call's result.

A need jumps to its row in the transcript. A pending question, form or permission of the card's own
session scrolls to the dock instead, and a subagent's opens that session. A `needs_user` call draws
as the Attention block in place of a tool row, and a jump tints it for 1.2 s (not with Reduce Motion).
A `needs_user` call is never folded into a tool group.

The block draws the `detail` as Markdown and its text can be selected. Its Copy takes the title and the
whole detail; a command in a fenced code block has a Copy of its own, so the tool's description asks agents
for one. The card's row leaves the fence lines out, and pressing it is how you reach the block.

The timeline owns the jump registry (`features/timeline/jump.ts`): a mounted stream registers
itself, and a jump to a session whose stream mounts later waits up to 3 s. `callID` is the tool
part's bare id, which the tool stores; the stream's own row id is `<messageID>:tool:<part id>`, and
the matcher takes both.

## Tasks

A window wide enough for the column has the session's task list there, as a Tasks section after Attention
and before Automations, and so does the phone's Work sheet; the composer then leaves its Tasks pill out. Every other
place keeps the pill and has no Tasks section: the popover and a wide window's side-panel tab never list tasks, and a
column the user hid hands them back to the pill. So do a subagent, which has no card, and a Trustme chat on a phone,
which has no side panel (`workSheetListsTasks`). The section's note is done over all ("3/7"), as the
pill's label is. Its rows (`TaskRow`) use the card's own scale and the status marks and lines of the
pill's rows (`taskLine`), so they follow the Work card size. A list with every task done stays, as the
pill does; a failed read shows the pill's alert with Retry inside the section.

The card and the pill read one source, `createSessionTasks` (`features/composer/tracks/session-tasks.ts`): the
full-history todo read once it lands, the loaded transcript before. A source reads only while its place
has the tasks: the session screen's on a phone and where the column fits (the Work tab, pill and menu item show for tasks
alone, so it reads before the sheet opens; the sheet's own joins that read), the composer's for the pill. The composer's `tasksInWork` follows the Work placement, a computed
of the layout and the tasks, so a resize across the column threshold hands the tasks from one place to
the other together: never a second copy, never a gap.

## Automations

The section lists what is scheduled for the session: a row each, soonest first. An agent's "wake me in 5
minutes" timer, its cron, a subagent's watcher and the Claude quota resume are all native OpenCode automations
(the plugin's resume and a parent's report hold are `experimental.automation.create` calls), so there is one
source and no second schedule to merge. The GitHub watches poll rather than wake on a time and show under
[Links](#links); OpenCode's own provider retry (`session.retry.scheduled`) lasts seconds and already reads as the session's Waiting status.
Neither is listed here.

An automation belongs to the card when its session created it, when its action prompts the session (wherever
another session created it: a timer aimed at it, a pool resume) or when one of the session's subagents,
grandchildren included, created it. A finished one-off timer (`at`, done) is history and drops off; a recurring
one that ran out stays as Done until someone deletes it, and a paused one shows as Paused. The order is the next
run, soonest first, then the ones with none (an event trigger, then paused, then done), newest first.
`features/work/automations.ts` owns the rules.

A row is the name and its state (Active, Paused, Done) at the right, the trigger and the next run under it
("every 5 min · next 2:35 PM", "at 4:30 PM", "cron 0 9 * * 1-5", "on <event>"; times in the automation's own zone,
as the Automations screen writes them), and a last small line when the reader could not guess it: "wakes this
session" for a prompt aimed at it, and "by <title>" for a subagent's or another session's. It has no controls.
Pressing it opens the Automations screen on the host, scoped to the session that created it (the screen's
"Created by this session"), on Done for a finished one; pause, resume, edit and delete are there. A card in the
household build (Trustme) has no section: it has Schedules, not the Automations screen.

**Data.** The host has one list, `GET /api/experimental/automation`; the section filters it in the app, so a
subagent's or an aimed-at timer needs no second read and no new RPC. `useWorkSummary` holds the list while the app
is seen and the session screen is open, whether or not a card is showing: a session whose only content is a
scheduled wake-up gets a card from it, so the read cannot wait for the card. It reads when first held, on each
return to it (a session opened, the app back in front) and when the session's run ends (`observe`, on
`time.idle`: an agent schedules during a run). OpenCode publishes no automation event, so nothing else
refreshes it, and nothing polls, as on the Automations screen. A subagent has no section.

## Where it shows

The card is a column only while the transcript keeps 720 pt beside it (`WORK_MIN_TRANSCRIPT` in
`features/work/layout.ts`): the column's width, 32 pt for its pane (`WORK_COLUMN_SIDES`: the pane's sides and the gap)
and 720 pt are the content width beside the sidebar it needs (`workColumnThreshold()`). For the Standard 240 pt column that
is 992 pt. Below it, the header's Work button opens a popover. The button also hides and shows the column; see [Kept state](#kept-state).

The column is a pane of its own (`features/work/column.tsx`), like the sidebar and the side panel: full height, 4 pt beside
the chat, on the page's fill with no outline or shadow, under a 44 pt row titled Work. The chat's header ends with the
chat. Where the window has no panes ([design](design.md#surfaces-and-alignment)) a line stands in for the gap, and Trustme's
column has no title: its tasks have their own. The maintainer chose this over a filled, a floating and a plain box.

Settings › Appearance › Layout › Work column width (per device, `workWidth` in the saved appearance settings; hidden on
a phone's compact layout) is one percent field: the width over Standard's 240 pt, a whole number from −17 to 100, so 199 to
480 pt. 0 is Standard and the default: the column as before the setting existed, 240 pt, or 264 pt on a wide window (below).
Any other number is a fixed width of 240 pt plus the percent, to a whole point (`workCardWidth`): +10% is 264 pt, +25% 300 pt,
+40% 336 pt, +60% 384 pt. The column fits where the content beside the sidebar is its width plus its pane's 32 pt plus the
transcript's 720 pt: 951 pt at −17, 992 pt at 0 and 1136 pt at +60%, up to 1232 pt at +100%. A column on a window with less
than that falls back to the popover under the Work button, as a Standard one does below 992 pt, and a narrower column keeps
its place a little longer.

The column follows each number as it is typed, with no Return. A number past the range is clamped to it (150 is 100), a point
ends a whole number, and Return or leaving the field shows the saved number again (an empty field goes back to it).

The setting is the number itself, `workWidth` in the saved settings. A value that is not a whole number in range (a name an
earlier build saved included), or not readable, reads as 0. An older app reads a number as Standard.

The Tasks section is part of the card, not a column of its own: it fills the same slot, so it takes the chosen width
with the rest, and it needs no setting of its own. Tasks alone have no popover to fall back to, so where the chosen
width does not fit they leave the column and are the composer's pill again.

The choice reaches `workLayout()` in `SessionScreen` through one bound value (`workWidth`, a computed
over the saved settings that no theme token reads), so changing it re-lays out the column in place: the transcript and
the card do not remount and nothing reloads. The popover keeps its 240 pt, and the tab and the sheet fill their body.

The Standard column grows to 264 pt (`workCardWidth()`, 10% wider) once the transcript still keeps its full 900 pt chat
width beside it: 264 + 32 + 900 = 1196 pt of content beside the sidebar, so a 1920 pt window with the default 304 pt
sidebar (1616 pt) gets 264. It is a function of the content width alone, so a window resize changes it with the
layout and nothing animates. The 900 pt is the Standard chat width, not the Chat width setting, so a Wide or Wider
chat does not move the threshold. Any other width is fixed and does not take it.

| Situation                      | Placement                                                                                            |
| ------------------------------ | ---------------------------------------------------------------------------------------------------- |
| Nothing to show, or a subagent | No card, no button, no tab                                                                           |
| Phone, or any compact layout   | The Work tab in the side-panel sheet, opened from the Agent actions menu or the composer's Work pill |
| The side panel is showing      | The fixed Work tab, and no column or popover                                                         |
| Wide enough, not hidden        | The column beside the transcript                                                                     |
| Otherwise                      | The popover under the header's Work button                                                           |

Tasks alone make a column or a phone's sheet and nothing else: a session with tasks and no needs, links
or repository gets the column where it fits (`workPlacement`'s `hasTasks`), on a phone the Work tab with its pill and menu
item, and no popover or tab anywhere else. Its header Work button shows only where it toggles that column, and a column the
user hid keeps the button so it can come back. The button's count and a wide window's fixed Work tab follow `hasContent` (needs, links, a repository or something scheduled), which
tasks don't touch. A subagent has no card, so its tasks never make a column (SessionScreen passes `hasTasks` for root sessions only) and stay in the composer's pill. See [Tasks](#tasks).

Every text of the card is a step of its own ladder (`workFontSizes()`, `features/work/text.tsx`), set in Settings › Appearance › Work card
size: 16 px on a pointer (a point over the Interface size's 15), 15 px, the phone's own sizes, on a touch device. The shared
ramp is not touched, and a detail row's 21 pt height grows with the card's `xs`. Its rows draw at book (400), the chat's
reading weight; section headings stay medium (450 at 0), mono branch names keep code's 400 and row tooltips keep normal
(300). See [design](design.md#components-and-hierarchy).

The card scrolls inside its own area in every placement: it is a scroll view that shrinks to what its holder
leaves (the column's pane ends with the window, the popover at its margin, the sheet and the tab with their
body), so a folder with many checkouts reaches its last row with the wheel, the trackpad or a finger.

The Work button carries the count of needs that block the agent (a pending question, form, permission or error; not `needs_user` items) while the card is not on screen. On the phone the
side-panel toggle carries it, and while a root session has a card (it has a Work tab) the compact layout's
composer pill row starts with a Work pill: the Work icon and "Work", no count, 44 pt press area, opening the
side-panel sheet's Work tab as the Agent actions menu's Work item does. A subagent and a session with an empty card
show no pill. Work is a fixed tab of session panels after Files and Git; it is not
persisted, and a Work tab that disappears while selected falls back to Files. See
[side panel](side-panel.md#tabs).

## Kept state

The app keeps two things per session, on this device (NSH Storage, `@hoorse:work-card/session-state`,
`features/work/card-state.ts`): whether the user hid the column, and which Links rows are unfolded. The same record
keeps which sections are collapsed (`collapsed`), once for every session on the device: collapse Repository and every
session's card opens with it collapsed. An older app ignores the field.
A refresh, a relaunch and a switch to another session and back restore them. They are not synced to
other devices or the daemon: the daemon has no per-session UI-state store, and device storage is where
the app keeps UI state ([data model](data-model.md#storage-owners)).

- A session with no saved choice shows the column. Hiding it with the Work button saves that
  session's choice and no other's; a session hidden by the user stays hidden after a relaunch. The
  device-wide `@hoorse:work-card/card-hidden` key earlier builds wrote is left in storage and
  ignored.
- The most recent 500 sessions are kept; the longest unchanged are dropped. A session left in its
  default state, with nothing unfolded, takes no space.
- Storage reads are asynchronous, so the shell draws no column, button or card until the saved state
  has landed (`workCardStateReady`). The first card drawn is in its saved state; there is no jump.
  Storage that is slow or fails must not hide the card: after 1.5 s it draws with the defaults, and a
  read that lands later still merges in.
- Not kept: an open popover and the phone sheet. They are transient overlays that any press outside
  closes. The side panel keeps its own open state and active tab (Work included).
- Needs rows do not unfold and the Repository "more checkouts" row is not kept.

A work tree's Repository section has up to three rows: the branch with its ahead and behind and,
beside them, the branch's total change since the default branch (`+5.2k −816`), the uncommitted files
with their line counts, and the pull request the agent linked. The PR row is the
session's own link (`edit_work_items`) to a pull request of the checkout's GitHub repository whose head
branch is the checkout's or not read yet (a named head branch wins, then the latest link). No linked
pull request means no row and no placeholder: nothing looks a branch's pull request up, so a session
with no links makes no `gh` call. The card shows no last commit (the plugin does not read `git log`).
An older plugin's `last` is ignored and its `pr: null` draws nothing; an older app against this plugin
still draws "No pull request yet" for an absent `pr`.

The line counts are `git diff --numstat HEAD` plus the lines of untracked files, which `git diff`
does not list. The plugin reads those files itself, by the Git tab's rule (a file over 1 MiB, or with a
NUL, counts none), bounded to 2000 files and 32 MiB a read; past that the count is a lower bound and the
card does not mark it.

The branch row's total (`total`) is what the composer pill shows for a folder that is exactly one
repository's root: the commits since the merge base with the default branch, plus the uncommitted and
untracked lines. The plugin reads it by OpenCode's own rule for branch-mode `vcs.diff`
(`work/branch-total.ts`), so the two agree for a single-repository folder: the default branch is
`origin/HEAD` (else the only remote's, `init.defaultBranch`, `main`, `master`), and the lines are
`git diff --no-renames --numstat --merge-base <default>` against the working tree, so a rename counts as a
whole file out and in, as in the pill. It does not call `vcs.diff`: that answer carries every patch.
A clone's `origin/HEAD` is read from its file, so a snapshot adds one git process; a repository with no
`origin/HEAD` adds up to four more, a history with several merge bases (which fail `--merge-base`; OpenCode
takes the one `git merge-base` names, and so does the plugin) two more, and the answer is cached with the snapshot. The figures show compactly
(`+5.2k`), in the uncommitted row's colours, after the ahead/behind; the branch name truncates first. A repository row
narrower than 300 pt (`TOTAL_BESIDE_MIN` in `repo-rows.tsx`, measured on the row like a link row's 440 pt: 207 pt in the Narrow
column, 226 in the popover, 248 in the Standard column, 272 in the Standard column on a wide window) puts the total on a line of its own
under the uncommitted figures, right-aligned, so neither it nor the branch is cut or drawn over the other; the Wide column (344 pt), the
tab (360) and the phone sheet (340 to 410) keep it beside the branch. The
total is left out when there is no default branch or merge base, when it is empty, and when it equals the
uncommitted lines (no commits since the base, which includes the default branch with nothing ahead): the
uncommitted row already says it. A nested checkout, and a worktree with a full row, carry the total of
their own branch. The pill also counts an untracked file over 1 MiB, which the card does not (above); the
TUI sidebar shows no total. `branch-total.e2e.test.ts` checks the two against each other on one repository.

A Repository row focuses the Git tab on that checkout through the git feature's `openRepository`
(`openCheckout` in `features/work/actions.ts`).

A session in a work tree that holds other checkouts (a clone of another repository, a worktree of one) lists
them too: the plugin answers the folder's checkouts (`kind: "checkouts"`, the same scan and bounds as a folder
that is not a work tree) instead of the tree's four rows, and the section reads "Repositories in <folder>". A
work tree with nothing nested keeps its four rows. The tree's own repository comes after the checkouts nested in it, whether or not it has a GitHub remote: a wrapper
folder (notes and tasks around the real projects) is often a repository too, and the work is in the nested ones. The nested ones keep their order (most uncommitted files first, then by name). Each shown
checkout carries the pull request the session linked for its branch, with the CI checks (`pr`, the tree's PR
rule: the links' own `gh` read and no other), drawn as a PR row under it only when there is one: a detached HEAD
has none and shows "detached HEAD", and a checkout with no GitHub remote shows none. The first 8 worktrees with
work under those checkouts get a full row of their own: branch with ahead and behind, uncommitted lines (read
through the same snapshot a checkout is) and the pull request linked for the worktree's branch. A nested clone stays behind "N more checkouts" until it has changes,
unpushed commits or worktrees with work, or its repository is one the session linked (a reviewed pull request,
once the agent links it). The composer's `#` list reads the same repositories: the tree's own, then the nested ones.

A repository lists its other worktrees under it, never as checkouts of their own: a folder that holds
checkouts shows each main repository once, and the session's own repository (or the worktree the chat
is in) shows the rest of its worktrees under its rows. Several fold behind one "N worktrees" row ("N other
worktrees" in a work tree), folded on every mount; pressing it lists every worktree the plugin sent as a row
of its own (the plugin sends at most 16: the ones with uncommitted files or unpushed commits first, then the
most recently used, and the count says how many exist, so the rest read "+ N not listed"). A single worktree
is its row, with no fold. A worktree row is a branch glyph, its folder's name, its files and ahead marks, and
its branch when that says more than the name: a branch whose last part is the name (`fix/token-xyz` under
`token-xyz`) or ends it after a dash (`chat-width` under `hoorse-chat-width`) is left out. A full row keeps its
second line for how far it is behind and its lines. A main repository whose
worktrees have work shows even when it is clean itself. The fields (`worktrees`, `worktreeList`) are
optional: an older app ignores them, and an older plugin's answer, with every worktree a checkout of its
own, still draws.

## Links

A link's row is its number and title, with its status after the title where it fits and under it where it does not. The
status is what `work.state` read from GitHub, in the one query per repository. The row's one glyph takes GitHub's colour for the
item's state (`stateColor`, which the Repository section's PR row, the composer's `#` list and the Board use too): green while open,
purple for a merged pull request or a closed issue, red for a closed pull request, muted for a draft or a state not read yet. The words
have no glyph of their own:

- **A pull request** says its state in words: Draft, Ready (open, no review decision), Review required, Changes requested,
  Approved, Merged or Closed, and for an open or draft one the number of failing checks ("Changes requested · 1 failing"),
  then the checks' dot (or ring while they run) and `passed/total`. The Repository section's PR row says the same. The
  words take GitHub's colours (`pullTone`): green for Ready and Approved, red for Changes requested, failing checks and
  Closed, orange for Review required, purple for Merged and muted for Draft.
- **An issue** has no status in words: its glyph's colour says open or closed, and the row adds only the merged/total count of its nested
  pull requests. Its project Status, when it is on a GitHub Projects (v2) board that has one ("Ready for review"), is in the unfolded
  details, with the board's title. The first board item that has a Status wins, and the text is one line of at most 60 characters.
- **OpenCode drops a field an RPC's output schema does not name,** with no error: the project Status, the head branch and the failing
  count were read and never reached a card until 0.1.8. `work/rpc.ts` ties each schema to its type (`Declares`), so a field added to the
  type alone fails the type check.
- **The project Status needs the token's `read:project` scope** (`gh auth refresh -s read:project`, which the user runs). A token
  without it makes GitHub refuse the field: the plugin reads that refusal from the answer, reads the repository again without
  the board in that same call (the only read that is ever repeated) and leaves the board out for 10 minutes before it asks
  again. The details then leave the Status out, with no hint and no error. A `project` scope includes it.

The row's width decides where the status goes: a row body of 440 pt or more keeps it beside the title; a narrower one (the 240 pt
column and popover, the 380 pt tab, the phone sheet) puts a status that has words on a second line under the title. The failing
count leaves the words ("Changes requested", the red dot and `14/15` still say it) where an estimate of the text's width says the line
cannot hold it; the unfolded link and the row's accessibility label always have it, and the words then give way to an ellipsis. A status with figures only ("0/1") or one word ("Closed") stays at the right. The choice is the
body's own measured width, the same in both layouts, so it cannot flip back and forth.

A nested link's title drops the part it shares with its parent's, unless only a reference or punctuation would be left: a pull
request titled "<issue title> (#691)" shows its whole title, not "(#691)". An unfolded link lists every field it has: the project
Status and its board, the checks (with the failing names, up to 3, and "+N" for more), the review, the merge state, the head and
base branches, who linked it and its watches, then "Open on the Board" and "GitHub". The session's sidebar row lists the
links' numbers on a third line ([sidebar](../packages/app/src/features/sidebar/README.md)). A right-click on the row, or a held
finger on touch, opens those two actions as a menu without unfolding it (`LinkRow`'s `ContextMenu`). The Repository section's PR
row has none of them: it opens the Git tab.

## Watches

An item `edit_work_items` adds takes a `watch`: the events the plugin reports into the session while it
runs. A pull request takes `checks`, `review`, `comment`, `merge` and `close`, an issue `comment` and `close`.
The set sits on the link in the record. One poller per process, on the service that owns it, reads every
watched item with one `gh api graphql` per repository a minute and says nothing about what was already
true when the watch began. It reads nothing while `gh` is missing or signed out. A link's unfolded
details show its set as a Watching row.

Signed out means the active login on the host in use (`GH_HOST`, else github.com): a bare `gh auth status`
fails for any account on any host. `gh` also calls a token invalid when it can't reach GitHub, so a failed status is
checked with `rate_limit` before it counts.

A failed poll waits the poll interval at least, then longer, up to 5 minutes. When the rate limit is spent, GitHub
is not read until the reset time `rate_limit` names, and messages already found still go out.

`review` reports the decision turning to approved or changes requested, and every review someone else submits, so a
second request for changes and the inline replies (each is a review) are told. `comment` reports others' new and edited
comments. Both compare the comments and reviews themselves, the last 10 changed comments and the last 20 reviews,
and leave out only those of the login `gh` uses. A snapshot saved before they were kept tells what was made or edited
since it was taken. The extra reviews list costs a poll one more point in a repository with 38 or more watched pull
requests, and nothing below that.

A commit keeps every check run, so one that a newer run replaced (a re-triggered workflow cancels the old one) is
dropped before anything is counted: only the newest of each name, workflow and event stands, as in `gh pr checks`. A
pull request with more than a hundred checks is read to the end; if a later page can't be read, its checks are left
out rather than counted short.

A `checks` watch reports a result, `passed` or `failed`, when the state changes to it, when the checks still running
under an earlier report finish, and when a new head commit gets its result, even the same one as before. A result still
waiting for the send window is dropped once the head moves or the checks run again. The snapshot keeps the head commit
and the running count for this; one saved without them is compared by what it holds, and reads checks started since it
was taken as a new result.

A change of the project Status (from one Status to another, not from or to none: a board added or the scope granted is not a
move) counts under `review` for a pull request and under `comment` for an issue, and reads "project status: <name>", the name
sanitised like a check name. The Status rides on the same query as the rest.

A change reaches the session as one synthetic message, at most one per item every 5 minutes. It
queues behind a running turn, wakes an idle session and never interrupts one. The text is fixed and
holds only what GitHub reported (logins, check names and project Status names are sanitised; titles, comment bodies and
branch names never appear). It says it is not from the user and approves nothing, and it is an
automatic input, so it never renews Claude's auto-resume budget.

A merge, a close, or ten readings that never find the item end the watch and clear it from the
record. A session that is archived or gone loses its watches, and unarchiving does not resume them:
the agent adds the item again with `edit_work_items`. At most 10 items per session and 100 per host are watched; the
plugin's storage keeps an index of them, which the writer sets before it writes the record and the
poller trims against it.

## Agent guidance

The Work tools and their guidance belong to root sessions. A subagent's context, compaction and generate
requests drop `needs_user`, `needs_user_done` and `edit_work_items` (`work/root-only.ts`
reads the session's `parentID` in a `session.hook`), so the model neither sees them nor can force a call:
OpenCode refuses a tool its request left out. A subagent that needs the user asks its parent with the
question tool or raises a permission, and the root links its subagents' pull requests.
The guidance below follows from that, since it is added only to requests that still have `needs_user`. A
session lookup that fails hides the tools, because the card is the root's. The block is under 1,000
characters because every root request carries it: say a rule once, where it applies, and leave what a
tool's description already says to the description.

A tool's description says what it does, and an agent reads it only when it already means to call the
tool. When to call `needs_user` (never for a question) and `edit_work_items`, and when to watch, is in the system prompt
(`work/guidance.ts`), added only for sessions that have the tools, to context and compaction
requests alike, and never to title or generate requests. The text is one constant, and compaction
carries it where context does: OpenCode's background summary is the main turn's request plus one
message, and it reads the main turn's prompt cache only while the prefix is the same bytes. Without
it on compaction, each summary re-read the whole conversation and the session waited on it.

The card holds the issues and pull requests a session works on because the agent puts them there: the
plugin never links one it only saw in a tool's output (several sessions push to one branch and open
pull requests side by side, so a push or a printed URL does not say whose item it is). The guidance asks
for every pull request the session opens, pushes to or reviews and every issue it works on, in one
`edit_work_items` call where it can, and tells the agent not to list those URLs in its reply: the card
shows them, and a reply names an item by its number only where the prose needs it.

The same hooks add one more line, "Tasks (todowrite): Keep task items short and plain. Update
regularly.", to every request that has OpenCode's `todowrite` tool, subagents included, after the Work
block when both apply. The tool is off by default (`experimental.todo`).

## TUI

The sidebar of a root session draws Attention, Links and Repository above Usage; a subagent's draws
none of them. Rows are 36 columns wide: the host's sidebar is 42 with its padding and scrollbar.
Clicking a `needs_user` need opens OpenCode's confirm dialog: Dismiss resolves it (the agent is told, as for the app's resolve), Close or `esc` leaves it. A new item plays no
sound and sends no notification.
