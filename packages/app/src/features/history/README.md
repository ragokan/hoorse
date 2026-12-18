# History

The `history` route lists only archived sessions across hosts, newest first, in date sections. Call `registerHistoryFeature()` once at startup.

Search and filter by host, age, folder or subagent. Active search and filters have chips. Use **Clear search** for **No sessions match**, or **Back** when filters leave the list empty. Multi-select supports bulk unarchive and delete.

Opening a row shows the session read-only (`{ kind: "session", …, archived: true }`). The row menu offers **Copy session ID** and **Restore**; **Delete** is a separate button. History does not offer Archive, mark-read/done, Rename or Open in file manager actions.

## Keys and focus

While History owns focus, `history.select-all` (⌘A) selects all rows matching the current search and filters, once loading finishes and no bulk action is running. A text field keeps ⌘A for text selection. Escape clears row selection unless an overlay owns it (`overlayOwnsKey("escape")`, e.g. a bulk confirmation or menu).

Focus ownership spans the whole screen. The list focus target (`history-selection-scope`) takes focus on mount if nothing else holds it. Pressing a row or checkbox focuses the list; clicking empty space returns focus to History.

A bulk action or a row's Delete moves the focus to the list before its control goes away (`keep`), so Escape and ⌘A keep working. In selection mode a plain row press keeps just that row selected, and Shift+click extends the range. Space on a focused checkbox toggles its row; Shift+Space extends the range like Shift+click (`keymap.bind("shift+space", …, { forFocus: true })`).

The row menu's labels come from src/app's action catalog (`actionMenuTitle`), with its pending title while it runs ("Restoring...").

## State and data

- Filters persist in Storage `@hoorse:history-filters` as `{ state, version }`. The folder isn't saved. Unknown keys are kept, but saved Archive and Status filters are dropped on read; neither filter is offered. The age filter accepts a custom day count (`BareInput` in `ui/filters.tsx`).
- Bulk actions run against a `BulkStore` (a `HostStore` satisfies it), four at a time. Busy counts come from `sessionStatus().type === "busy"`. Successful bulk unarchive removes the restored rows without a manual refresh. Row and bulk deletes both prompt with **Cancel** and **Delete**; an already-gone session counts as deleted.
- After an action History calls `HostStore.sync()`, which re-reads a loaded archive with the catalog, so a newly archived session moves into History on the same refresh.
- Row state (pending operation, delete error, open menu) lives in signals keyed by row, because `List` recycles rows.
- `archived.ts` builds the archived-session tree; the Command Center uses it too.
- The host filter is src/ui's non-searchable `HostFilter`, labelled from src/features/hosts. It lists **All hosts** first, then hosts with the local host first when present. Opening it retries offline hosts (`retryOnOpen`).

## Row layout

`historyRowLayout` (`logic/row-layout.ts`) picks the layout (wide with host, wide, stacked) from the row's own main width, between its checkbox and its actions, not from the window width. The geometry test in `dev/history.test.tsx` checks stacking and host-column visibility at representative window widths.

## iPad and Android

- Compact rows stack: `historyRowLayout(width, isCompact())`.
- The delete button and kebab always show on iOS, Android and the compact layout.
- A 400 ms hold starts the selection.
- Filter triggers are `md` in the compact layout, and the bulk bar says "Cancel" instead of "Clear".
- History's keys stand down while the compact drawer covers the screen.
- The compact filter menu's sheet is titled with the filter's name, and the row menu's with "Session actions" (`sheetTitle`).

Test: the History case in `src/features/palette/dev/integrated.test.tsx` (Android 412×915).

## Tests

From `packages/app`:

- Build the palette dev entry: `nsh build src/features/palette/dev/Entry.tsx -o .nsh/palette-out`.
- Check and test: `nsh check` and `nsh test src/features/history/dev/history.test.tsx`. The palette fixture keeps Build box offline so opening the host filter exercises retry without bringing that host online.

## Gaps

- **Space / Shift+Space** on a focused checkbox isn't verified headlessly: the test API reports no keyboard focus for views, so a test can't move the focus to a checkbox.
- **Focus after search:** In headless testing, the first row press after the search field had focus produced no focus-in from `FocusRegion.focus()`, so ⌘A and Escape needed a second press. One press worked from elsewhere. Reported to `src/app`; not verified on macOS.
- **Desktop touch-mode selection:** Long-press selection was not verified on desktop; the cited mobile case is on Android.
