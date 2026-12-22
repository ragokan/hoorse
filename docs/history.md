# History

History lists the archived sessions the connected hosts hold, most recently active first (`session.time.updated`), with filters, selection and bulk actions. The code is in `packages/app/src/features/history/`. What a session is and how it is archived or deleted is [agent lifecycle](agent-lifecycle.md); this doc owns what History does with them in bulk.

## One list, in memory

The catalog holds only active sessions, and History never lists one: an unarchived session is not in the archive. The archive is a separate source (`store.archivedSessions`) that a host reads, to exhaustion, only while something observes it. History observes it with `useSidebarTree({ archived: true })`; Command Center also observes it while searching workspaces. Once a host's catalog and archive have answered, its rows are complete in memory; rendering is virtualized. Filters, the result count, Select all and every bulk action work on that list, never on the painted rows. Nothing asks the host for another page.

- **Until a host answers**, none of its rows are listed. History waits for both the catalog and the archive because an archived row may have a parent in the active catalog. Select all waits until no host is still loading. Sessions archived elsewhere appear when the host's archive reflects the change; restored sessions leave the list immediately.
- **A failed archive read** keeps the archived sessions already known and adds a notice with Retry. The tree cannot say which host failed, so the notice names none.
- History retains an answered archive through reconnect, including on a host with no active sessions. The archive is not persisted, so a cold offline launch cannot list it.

## Filters

Filters compose: a session must pass all of them. Every row is archived, so there is no archive or status filter. Older saved `archive` and `status` keys are dropped on load.

- **Folder** selects one project folder by host and directory. It is not saved: folders come and go, and a stale key would hide everything. Hidden and throwaway projects leave the project lists only: History still lists their archived sessions.
- **Host** is offered when more than one host is connected.
- **Age is strict.** For "Last active," choose "Older than" 1, 7, 30 or 90 days, or enter a whole number from 1 to 3650. The cutoff uses `time.updated`: a session exactly N days old does not match. History holds one `now` per pass, renewed every five minutes and on refresh, so a row does not cross the line while you are selecting.
- **Subagents** are hidden by default. A search looks through that filter but never past age or folder: hiding old sessions and then searching for one would otherwise bring back what you asked not to see.
- A missing native parent promotes its surviving branch to a root. The default subagent filter keeps that root visible, including archived orphans; its surviving children remain subagents.
- A search also reads each session's path, which is a random temp directory in test fixtures, and is typo-tolerant and matches subsequences, so a word can match a path it does not appear in. In a test, assert what a search finds; no word is safe to expect nothing from.
- When narrowed, the summary compares matches with the total in scope before filtering. The count is partial while any host is loading. Tap a chip to clear just that filter.
- Preferences persist under `@hoorse:history-filters`. Unrecognized keys are kept so a newer build's preferences survive.

## Selection

Selection (`createHistorySelection`) uses the sidebar's `sessionRowKey` (`[serverId, sessionID]`), so one ID on two hosts is two rows. A row removed by a filter, delete or refresh leaves the selection and is not selected again if it returns.

With nothing selected, a plain click opens the session. Cmd/Ctrl+click or the hover checkbox toggles a row; with a selection active, a plain pointer click selects only that row. Shift+click replaces the selection with the range from the anchor; Cmd/Ctrl+Shift+click adds that range. On touch, long-press to show row checkboxes, tap to toggle rows, and use Cancel to leave selection mode.

The selection bar shows the count and offers Select all while some matches are unselected. Select all covers every match, painted or not. Rows being archived or restored must be disabled and expose that state to assistive technology, not just ignore presses.

### Archived sessions

An archived row opens read-only: the session route with `?archived=1` shows its transcript and older pages, and a "This session is archived" callout with Unarchive replaces the composer, so Hoorse cannot send to it as a side effect. Unarchive restores the branch as the bulk action does, children included, and the chat becomes live in place. A same-folder subagent whose parent is live is the exception: once live it moves to its parent's view, in the side panel, as any hidden subagent does. If Unarchive fails on the opened session itself, for example because its folder is missing, the error stays in the callout. A child failure after the opened session was restored is shown as a toast.

On OpenCode 2.4.4 and later, HTTP input from any client does not restore an archived session, so a turn admitted to one runs where only History shows it. The daemon reads the session before input that would start a turn, a prompt, command, skill or compaction (`refuseArchived` in `packages/server/src/opencode/index.ts`). A session OpenCode reports archived gets `session_archived`, and the input never reaches OpenCode. The input goes on only for a session OpenCode reads as live, or after OpenCode's own not-found naming it, which is OpenCode's answer to the input too. Any other answer is refused as `opencode_unavailable` rather than sent unchecked. The app refuses what it already knows.

One race remains: an archive that commits after the daemon has read the session as live and before OpenCode admits the input. The window runs from OpenCode's answer to that read through forwarding and OpenCode's preparation of the input, attachment reads included, to its admission. Nothing bounds its length; it depends on the input and the host. An archive from any client can race this way: Hoorse's own, from this device or another, the native TUI, Desktop or CLI, another HTTP client, and the plugin's own archives, such as a finished subagent's.

A Hoorse archive inspects the tree again just before it commits. Archiving a session takes its whole descendant tree; the app asks only when running work in that tree would stop, or for a local-only recoverable folder. When that inspection sees a change since the one the user confirmed, such as input admitted to a session in the tree, the plugin refuses the archive with `stale_revision` and the app asks for a fresh inspection. Input admitted after that last inspection is not seen. The daemon does not order its own archives against input: that meant holding both past their callers, and recovering from a hold whose answer was lost cost more than the window. Closing the window needs OpenCode to check the archive inside admission.

### Keyboard ownership

Cmd/Ctrl+A is two checks, both of which must pass:

1. The History binding runs outside text inputs, the composer and Command Center. A text field keeps its own Select all.
2. History owns focus: focus is in the History screen or on the sidebar's History row, or on nothing after the last click or focus change was in one of those.

Focus often lands on nothing. A click on the title or empty space, blurring the search field and a focused control that unmounts, such as the bulk bar's Clear, all leave it there, and so does a click on blank sidebar space. The last click or focus change tells them apart, so History declines Cmd/Ctrl+A on blank sidebar space. A compact sidebar drawer covers History without taking its focus, so History declines while the drawer is open. A key nothing handled is not prevented: Cmd/Ctrl+A on another surface still selects text.

The History list wrapper takes focus on mount only when nothing holds it or the History row that opened the screen does. A sidebar row, a text input or anything inside History keeps its focus: History can mount late, and taking focus then would pull it from the control the user is using.

Before a confirmation, History takes focus from the control that is about to go away: a bulk action swaps the bar's buttons for progress, and a row's Delete or Retry disables Delete while the session is checked and removes the row's error, Retry and Dismiss with it. The confirmation returns focus to whatever held it when it opened, and focus inside the confirmation counts as outside History, so History would otherwise lose the key. Only that control's focus moves: a press can end after the keyboard has moved on, to search or the row's menu for example, and that focus stays.

Escape clears an active selection only while History owns focus. `history.clear-selection` stands down when a drawer covers History, a bulk action is in progress, or an overlay such as a confirmation or menu owns Escape. Settings has a separate `settings.close` binding. See [keyboard shortcuts](keyboard-shortcuts.md).

## Bulk actions

The bar enables each action only when there are eligible selected sessions and shows how many it can act on.

Delete and Unarchive report progress and keep at most four native calls in flight per action. Stop prevents new items from starting without cancelling calls already in flight. An individual failure does not stop the batch: failed rows stay selected, and Retry failed runs only those failures. Unarchive also counts a child it took along and could not restore. Its parent is restored by then and has left the list, so it cannot stay selected; Retry failed still runs that branch again, which restoring an active session allows.

**The report outlives the selection.** Failures, skipped sessions and a Stop are reported in `HistoryBulkReport`, which the screen mounts beside the bar, not in it. An action that skips every session leaves nothing selected and the bar goes away with the selection; the report stays until Dismiss or the next action. The failed sessions travel with the report, so Retry failed still works after the selection was cleared.

- **Delete** is permanent. Native `session.remove` deletes the entire native subtree, including archived children. The confirmation uses a fresh host inspection, not the local replica, so even archived descendants History has not read count. It can stay open for any length of time, so the host is read again once you confirm, and a session that has since started running or been restored asks again. The row's Delete does the same. A selected descendant covered by a selected ancestor counts only once. The confirmation gives the exact total, identifies the children included and any running sessions it will stop, and warns that deletion cannot be undone. A session already gone counts as deleted. Stop prevents the next root from starting; closing History, reloading or disconnecting does not interrupt an admitted root's native delete. A delete that has not replied after three minutes reports "still deleting" and releases History for other actions without cancelling native work. A timeout or lost reply leaves that root's outcome unknown until the list refreshes. See [permanent deletion](agent-lifecycle.md#permanent-deletion) for ownership and failure limits.
- **Unarchive** uses `sessions.unarchive` per archived branch, children included.

## Testing

- Backdate fixture sessions in the service database: the native API cannot set their timestamps. Use a fixed clock for age boundaries.
- Archive sessions natively before opening History to exercise the archive source. For read-only open, use a paged session: open it from History, read the oldest page, unarchive, then send in the same session.
- Exercise Select all with more matches than can be painted and test ownership through the real key pipeline. Use a missing-folder fixture to trigger a bulk skip and verify the report survives an empty selection.
