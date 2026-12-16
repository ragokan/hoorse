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
  repositories from git. It is never stored. A failed read keeps the last value and marks it stale.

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
button also hides and shows the column, and that choice is kept per device.

| Situation                    | Placement                                                                |
| ---------------------------- | ------------------------------------------------------------------------ |
| Nothing to show              | No card, no button, no tab                                               |
| Phone, or any compact layout | The Work tab in the side-panel sheet, opened from the Agent actions menu |
| The side panel is showing    | The fixed Work tab, and no column or popover                             |
| Wide enough, not hidden      | The column beside the transcript                                         |
| Otherwise                    | The popover under the header's Work button                               |

The Work button carries the count of needs while the card is not on screen. On the phone the
side-panel toggle carries it. Work is a fixed tab of session panels after Files; it is not
persisted, and a Work tab that disappears while selected falls back to Files. See
[side panel](side-panel.md#tabs).

A Repository row opens the Changes tab on that checkout through `openRepository`
(`features/work/open-repository.ts`), which calls the git feature's own. A seam that declines falls
back to the branch's pull request.

## Attention

A session with an open `needs_user` item shows as `needs_input` in the sidebar, like a pending
question (`workNeedsUser` in `core/model/status.ts`). The daemon also pushes once per new item; see
[notifications](notifications.md#needs-you).

## Agent guidance

A tool's description says what it does, and an agent reads it only when it already means to call the
tool. When to call `needs_user` and `work_link` is in the system prompt (`work/guidance.ts`), added
only for sessions that have the tools, and never for compaction, title or generate requests. The text
is one constant so the prompt cache keeps hitting. `claude-agent` builds its instructions from
`system` before plugin hooks run, so for it the plugin prepends the text to
`claudeCodeInstructions`.

## TUI

The sidebar draws Needs you, Links and Repository above Usage. Rows are 36 columns wide: the host's
sidebar is 42 with its padding and scrollbar. Clicking a `needs_user` need of this session opens a
dialog, where `d` dismisses it and `esc` closes. The attention sound plays only for `needs_user`
items that appear after the sidebar opened.
