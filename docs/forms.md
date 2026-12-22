# Forms

Put non-trivial form transitions in a plain TypeScript model. The component renders its
snapshot and dispatches intent.

## The form model

Construct one model per editing lifetime. Do not reconstruct the model when a catalog, connection
or list changes: that erases an in-progress draft. Keep closing content mounted until dismissal
completes.

A composer's draft belongs to its mounted form even when that screen is inactive in the stack.
Do not sweep empty or inactive drafts. Remove their checkpoint on completion/adoption or explicit
discard; host removal waits until no mounted form borrows the owner. Keep text, files and selection
in that same lifetime. The New session title is not part of the draft: it is the launcher form's
own field, kept across project changes and gone on reload.

New session launchers on a host share a draft. A launcher's first prompt moves with the draft
into its session. The draft stores no sender: each send or retry takes the initiating borrower's
sender (launcher or session), and the attempt carries its delivery choice, including queue-first.

An in-progress question answer belongs to the form, not the card. Keep each edit and the current
page by host, session and form so a remounted card can restore them. Drop the draft when the host
accepts a reply or dismissal, a pending read stops listing the form (on remount for a released
chat), or the host is removed. Keep only the 32 most recently edited forms, in memory. Persisting
them would require pruning answers settled while the app was closed. Unlike composer checkpoints,
these drafts do not survive reload: test restoration by switching chats in the sidebar until the
card unmounts, not by reloading.

Seed edits from the record being opened, including its revision and display values. Treat late
catalog data as an explicit input if the form needs it. Keep selected labels stable while the
available options change. Mount a fresh instance when switching records or starting another
create flow.

Keep validation and submission state in the model when they interact. Agent settings preserve
redacted request-header names as keep markers and submit against the opened config revision.
Do not turn a redacted snapshot into replacement credentials or silently retry a revision
conflict. See [OpenCode config](opencode.md#config-and-plugin).

## Form kit

Use shared controls from `src/ui`; keep common geometry and interaction states in that layer.
Use one field size throughout a form: `sm` on wide layouts, `md` on compact layouts.

Use `TextField` and leave in-progress text and IME composition to the editing control. Seed an
uncontrolled field with `defaultValue` and forward edits through `onChange`. Use the composer
draft's `replaceText` for programmatic changes to composer text.

`AdaptiveRenameModal` takes its `initialValue` each time it opens and ignores changes to it until
it closes. The input is uncontrolled, so a live prop that moved under the draft, such as a title
renamed from another client, would reset the modal's draft and pending state while the field kept
the user's text. A caller passes its current value and keeps no copy of its own.

Hide controls for capabilities that do not apply. Disable temporarily unavailable controls;
when a retained control explains an API limit, keep the reason beside it. Keep copy short;
validation errors belong beside the field.

A form whose primary action stays disabled while the answer is incomplete says why beside it. On a
phone nothing hovers, so a dimmed button alone reads as broken. A question card names the blocker:
a missing answer, an answer past the field's counts, lengths or bounds, another open question, or an unreachable
host. Show the reply in flight, then
show sent or dismissed when the host accepts it, without waiting for the pending read to catch up.
`formLimit` mirrors the checks OpenCode makes before it takes a reply. It leaves `pattern` and `format` to OpenCode,
and a reply OpenCode refuses (400) shows OpenCode's reason instead of "Try again".

Keep the question actions and their reason below the options and custom-answer field on every
layout, scrolling with the transcript. Use a row on wide layouts and stack the actions on phones.
Show the reason on its own line under the buttons while there is one; with none the line takes no
space. Keep the same buttons until settlement so keyboard focus isn't lost. Retry a session read
invalidated by overlapping changes without flashing a failure above the composer.

Show a field's error once you have edited that field, and every error once you have tried to
submit. An untouched form shows none. Derive the error from the current draft, so it goes when the
field is fixed, and drop a failed attempt's message as soon as any field changes. Keep Save
available while the form is incomplete so the attempt can reveal what is missing; the model decides
what an attempt does.

Build a sheet form on `FormSheet`. It puts the actions, and the message of a failed attempt, in the
sheet's footer: the software keyboard shrinks the sheet's frame, not its scrolled body, so actions
inside the body end up below the fold with the password field focused. While `pending` the actions
disable and no drag, backdrop, Back or Escape closes the sheet; leave `pending` unset where closing
mid-save is safe.

Use `autoFocus` for a field that mounts with a sheet, not an imperative `focus()` during mount.
Give it a fresh mount for each opening so it takes focus even if the sheet reopens before its
exit finishes.

## Automations

The app has no create form: agents create automations with their `automation` tools, which
OpenCode authorizes against the creating session. The daemon keeps `experimental.automation.create`
routed for the plugin.

The details sheet keeps its fields read-only; its Edit button opens a form over OpenCode's own
`experimental.automation.update` (`PATCH /api/experimental/automation/{id}`, 2.6.0). The form is a stacked
`FormDialog` on `AutomationEditModel` (`features/automations/edit-model.ts`), seeded once from the automation as the
sheet shows it: name, trigger (Once, Every or Cron and its value), the action's text (prompt, command or
Code Mode JavaScript), Expires and, for code and shell actions, Timeout. Save sends only the fields that
changed, with `false` to remove an expiry or timeout, so OpenCode keeps the id, session, run count and
everything else; the sheet then reads the automation again. A changed trigger carries the zone the details show,
and a changed prompt or code action carries its target or arguments, since an action is replaced whole.
Times, durations and cron are checked by OpenCode, which answers a refused save in the footer. The form stays open.

Edit needs `automation.manage` and `session.write`, as create does: a new action runs with the creating
session's authority. It is left out of an MCP event watch, which only the session's `automation_update` tool can
authorize; the details say so instead. Use one native list read per host; OpenCode filters each row by its Location. A session-scoped
list shows automations created by that session and can return the feature-disabled refusal even
when automations are available elsewhere on the host. Without change events, refresh after
mutations, on reconnect or foreground return, and on demand.

## Settings rows

Use `SettingsSwitch`, `SettingsSelect`, or `SettingsRow` around another control, such as a button.
Keep rendered rows as direct children of the `SettingsCard` and let the row size its trailing
control. Each row draws its top border unless it is the first child; use `class="border-t-0"` if
a row below a non-row element should not have a divider.

Use `SettingsSelect` for settings choices: show a leading swatch or icon where useful, and
separate option groups. Bind host or desktop settings on the page that owns their save failures.
For inline number and text settings, keep edits in the field, commit on blur or submit, then show
the saved value. Appearance previews follow the draft as the user types, and the Work column width saves each number as it is typed ([Work card](work-card.md#where-it-shows)).

A save must stay associated with the edit it carried. A late acknowledgement must not replace
newer text, and a late failure needs a visible owner. Prefer explicit Save where leaving a
screen could otherwise lose an uncommitted field.

## Data gating

Render disconnected, loading, error and ready states distinctly. A host that has not answered
has not returned an empty list. Retain previous data where the resource supplies it and expose
Retry on failure. Keep controls enabled while a read refreshes retained
data: one config write brings several change events, each its own read, and a control disabled
for each drops a press that lands then. A write sends the revision it was shown, so a change it
missed is refused as stale.
