# Files

The side panel's **Files** tab (the folder's file tree) and **file** tabs (the read-only viewer). Files is
**read-only apart from Delete**: it has no editor, Save, Find in file, create/rename/duplicate, HTML preview, Size or Modified sort, or syntax colors for an editor. Delete removes a file or folder for good (no Trash), after a confirm dialog.

`src/features/index.ts` registers it with the rest of the features (`registerFeatures`):

```ts
registerFilesFeature(); // tab kinds "files" and "file"
registerPanelFeature(); // the side panel's tab row (src/features/panel)
```

Opening a file anywhere: `openInSidePanel({ scope, target: { kind: "file", path, lineStart?, lineEnd? } })`
(path folder-relative or absolute; `escapeExplorerPath` for relative paths). The palette's Quick-open opens
file tabs this way.

## What Files does now

- **Tree**: NSH's `Tree`: the arrow keys, Home and End, typeahead, Left and Right to collapse and expand, and Return on a file to open
  it. Its own row carries the item's label, the selection, the expanded state and the hover fill; the row's content is the app's
  (`TreeRowItem`), and a press on a file's content selects and opens it (the tree's own press would only select), a folder's is the
  tree's. The context menu and the drag source sit on that content, so tests press, right-click and drag a row by its content
  (`dev/rows.ts`), not by its label. Folders first, then by name (`compareExplorerEntries`, `logic/tree.ts`), listed through core
  `files.list` (OpenCode's own file listing). No Size or Modified sort: a sort an earlier version saved is
  ignored. The header has Show hidden files and Refresh only. Show hidden files defaults to on (only a stored `false` hides them).
- **Text files** show highlighted source in a read-only native Editor on every platform (`ReadOnlyCodeView` in
  `src/ui`, drawn on the side panel's own surface with no card around it, with a gutter of line numbers (muted, the code's size, not selected or copied; a wrapped line takes one number), coloured by the theme's syntax group; the Editor
  resolves every name, alias and extension itself, so `mjs` and `h` colour as JavaScript and C). The Editor holds the whole
  file (the toolbar counts its lines). Selection copies (`mod+c`, the context menu), as in any Editor. The file follows changes on disk
  (core `files.watch`); a deleted file says so. A line target (`lineStart`) scrolls the Editor to the line once per
  request, so a re-read does not undo the reader's scroll.
- **Markdown** has a **Preview | Source** control in the toolbar (test ids `file-mode-preview` and
  `file-mode-source`); each view keeps its scroll position while the other shows (`RetainedView`). Preview:
  - YAML front matter as a table; over 64 KiB (`MAX_FRONT_MATTER_LENGTH`) it stays in the text. The parser is
    the flat one in `logic/markdown-document.ts`: the `yaml` package is not installed.
  - A link to a file opens it in a file tab, resolved next to the document; `#L12` / `#L12-L20` open Source at
    that line. Web links open outside.
  - Relative images load (components/markdown/images.ts, image-decoding.ts, source.ts): the preview draws each image
    itself through the timeline Markdown's `renderImage` (`DocumentImage` in `components/previews.tsx`), in a
    fixed box (alone in its paragraph: the text's width, 320 tall, contained, radius 8; in a line of text: a square
    the line's height). A file next to the document is read from the host once it is online (`files.read`, up to
    4 MiB) and shown from its bytes; the box stays empty while it loads. One that names no file, isn't an image, is
    over 4 MiB, fails to read while the host is online or doesn't decode reads "<alt> (unavailable)" in its place; a
    failed read is read again when the host comes back. Web, `data:` and `blob:` images show as they are.
  - A link to a line opens **Source** at that line, and so does a Markdown file over 1 MiB (it opens on
    Source; Preview stays one press away).
- **File actions** are one shared menu (`components/file-actions-menu.tsx`): Open file, Open in default app,
  Reveal in Files (not on the tree's own rows), Copy path, Copy relative path, Reveal in Finder, Add to chat
  (explorer rows and filter results, files only, while a session shows the folder), Collapse folder, Open in Zed
  for a folder row (the shell's `directoryEditorOpener`, on this Mac or over SSH), and Delete last. The
  file tab's menu (`file-tab-menu.tsx`) and the Files tree use it. Dragging a file row onto the session
  (pointer platforms; the row's `dragValue` carries the folder-file payload of `../composer/folder-drag.ts`
  to the session's `onDrop`, which hands it to the drop sink) attaches it the same way. A row is a drag
  source only while its tab is active and the panel is shown: NSH ends a drag when its source stops being one,
  but a source hidden mid-drag (⌘L) never ends it, and the session's backdrop and the preview would stay until
  the next click. Open in default app and Reveal in Finder run
  only on this Mac (a local host) and refuse executables and launchers (app `openPathInDefaultApp` /
  `revealPathInFinder`); iOS and Android have neither.
- **Filter** uses core `files.find` (OpenCode's file search): files and folders, with hidden entries shown
  while Show hidden files is on. The note "Search skips files that Git ignores." shows under the field. A
  result opens the file, or reveals a folder in the tree.
- **The host reconnecting** (core's `hostReadState`, `src/core/stores/host-store.ts`: online, connecting or offline from the link's status):
  - Files opened while the host is away says "Host is not connected" (offline) or shows loading
    (connecting), and lists by itself once the host is back. A tree it has already listed stays through the
    reconnect and is read again once the host is back on a new connection (`host.connectionEpoch()`); a hidden pane reads once it shows again.
  - A file tab that has not loaded waits for the host and loads by itself.
  - An open file stays on screen with a quiet "Reconnecting…" mark (`ReconnectingBadge`, bottom right).
  - The filter keeps its results while the host is away; a new search says so and runs once it is back.
- **Large files**: up to 10 MiB open as source (`MAX_VIEWABLE_BYTES`); larger ones say "This file is too large
  to display". Binary files show the binary state; images open in the zoomable image panel.

## Delete (`fs.entry.delete`)

The menu's last item, after a separator: destructive text and the trash glyph, on a file (tree row, filter
result, file tab, the sheet's file actions) and on a folder row; never on the project root. The menu item is
always "Delete". It always asks first through `confirmDialog` (`state/host-actions.ts`
`deleteExplorerEntry`), with the wording for what the daemon will do, read from the host's
`server_info.deleteMovesToTrash` before asking:

- **Trash** (`deleteMovesToTrash: true`): "Move <name> to the Trash?" or "Move the folder <name> and
  everything in it to the Trash?", message "You can restore it from the Trash.", Cancel and a destructive
  "Move to Trash"; success toasts "Moved <name> to the Trash".
- **Permanent** (the capability is absent or false): "Delete <name>?" or "Delete the folder <name> and
  everything in it?", message "This can't be undone.", Cancel and a destructive Delete; success toasts
  "Deleted <name>".

`FilesApi.delete` calls `HostTransport.deleteEntry` (`fs.entry.delete.request` / `.response`, permission
`files.write`). The daemon's `deleteExplorerEntry` resolves the path inside the canonical project folder
(lexically and after `realpath` of the parent), refuses the root itself ("Cannot delete the project root"),
paths outside it and symlinks whose target escapes the folder ("Access outside of the folder is not allowed");
a link that stays inside is removed as a link. Every guard runs before any command. With the guards passed,
the daemon moves the entry to the Trash when the platform has its command (`file-explorer/trash.ts`): on
macOS `/usr/bin/trash` when it exists, run with the resolved path as one argument, no shell and an absolute
executable path; on Linux `gio trash` when `gio` is on PATH. Otherwise it deletes permanently with
`fs.rm(path, { recursive: true })` (a folder with everything in it). A failing Trash command reports its
stderr (or exit code) and never falls back to permanent deletion. `server_info.deleteMovesToTrash` reports the
same platform check. `FileObserver.recheckRemoved` re-checks watched files under the removed path so their
tabs report the deleted state even when the directory watcher misses a parent folder's removal.

After success `dropExplorerEntry` removes the row (with cached listings and expanded paths under it) and the
toast confirms; a failed call shows the daemon's message with `toast.error` and keeps the row.

## iPad and Android

One component with branches (`isCompact()` and `isNative` from `src/app`, read inside JSX; sizes from `src/ui`). The
panel around it is the shell's: a column on the Mac and a wide iPad, a bottom sheet on a phone and in Split View.

| Where | Mac | iPad and Android |
|---|---|---|
| Pane toolbars (`PaneContentToolbar`: the Files header, a file's size / Copy path / Preview \| Source row) | 44 tall (`TOUCH_TARGET`, as the header), 20 pt buttons, 14 pt glyphs | 44 tall (`TOUCH_TARGET`: one touch target), 44 pt buttons (`IconButton` `compact`), 20 pt glyphs; the trailing padding follows the frame size (`paneContentToolbarTrailingPadding`). Touch sizing applies below 600 pt and on iOS and Android at any width |
| Tree row actions | right click | a long press (ui `ContextMenu`) selects the row and opens the menu, a sheet on phones (Delete is one 44 pt row); no Reveal in Finder, Open in default app or editors (no desktop host) |
| Filter field | stays focused | `releaseFilterKeyboard` (`logic/filter-keyboard.ts`): a file opened from the tree or the results first blurs the filter if it has the focus, so its software keyboard goes |
| Source viewer | the read-only Editor, one per file; a line target is revealed once per request | the same Editor (a tap does not raise the soft keyboard); its sideways scroll reaches the drawer (`ReadOnlyCodeView`) |
| Markdown preview | 16 pt side margins | 12 pt below 600 pt (`px-3 md:px-4`) |
| Scrollbars | the app's overlay bar | the system's indicator (ui `ScrollArea`) |
| Explorer toolbar buttons | take presses up to 8 pt outside their frame | the same, over the 44 pt frame: an 8 pt `hitSlop` on Show hidden files and Refresh (`ToolbarButton` `hitSlop`, ui `IconButton` `hitSlop`), now on the outer side and vertically only so the pair 1 pt apart does not overlap; the file's toolbar uses the small button's default 4 pt slop, capped to half its 4 pt gaps |

Not in Files:

- `find/*` (the in-file find bar) is the chat's, not Files'; `assistant-file-links` has no platform branch.
- Download (`hooks/use-file-download.ts`, `stores/download-store.ts`): the menu item and the binary state's button go
  through the app's download service (`downloadFile`): the bytes over the open connection (Core's `files.read`), then
  ~/Downloads with a toast on the Mac, or the share sheet on iOS and Android. The read reports chunk progress
  to the progress toast (percent, speed, ETA: `download-toast.tsx`). The cap is NSH `writeFile`'s 8 MiB
  single-write limit (no append in NSH): larger files are refused before writing. There is no
  HTTP download route (`/api/files/download` with a token), so the toast fills only as socket chunks
  arrive, and no download over 8 MiB (it needs a native append).

## Reveal in Files (`files.reveal`)

`registerFilesFeature()` handles the shell's `files.reveal` command (`revealInFilesCommand.handle`), which a
folder path in the transcript and the file tab menu call through `revealInFilesTab(scope, path, { expand })`.
The handler records the request (`requestReveal`, `state/explorer.ts`; the folder itself, `""`, becomes `"."`);
the shell opens the Files tab. `FileExplorerPane` consumes it once the tab
shows: lists and expands the ancestors (and the folder itself with `expand`), clears the filter, shows hidden
files when the path is hidden, selects the row and scrolls it to the middle; an unknown path toasts "Could not
find the entry in Files". `revealInFiles(scope, path)` (the file tab menu) records and opens the tab itself.

## Verified

- `nsh check`: no errors. `nsh build` and `nsh build src/features/files/dev/Entry.tsx -o .nsh/files-out` build.
- Headless, one file at a time (`nsh test <file>`):
  - `markdown-images.test.ts`, `markdown-document.test.ts`
    (4: front matter table, the 64 KiB cap), `tree.test.ts` (3: folders first, then by name), `paths.test.ts` (3:
    filesystem roots).
  - `files.test.tsx` (27): tree and its saved state, toolbar without sort or new-entry controls, source with
    its toolbar, following disk changes and deletion, the Preview | Source control and each view's scroll
    position, HTML as source, a 2,500-line file in one Editor, a line target, Markdown over 1 MiB on Source, front
    matter over 64 KiB, the filter (files, folders, the Git note, hidden files), the context menus with Delete
    last and no create / rename / duplicate, Files and Git as the fixed tabs with New Side chat the only "+" item,
    and Delete: the permanent confirm dialog with the file and folder wording, the Trash wording from a host that
    advertises `deleteMovesToTrash`, Cancel keeps the file, confirming removes it through the fixture transport
    and toasts, the tree drops the row and its subtree, an open tab shows "The file was deleted.", and a failed
    delete (including a failed Trash command) shows the daemon's message and keeps the row.
  - `files-links.test.tsx` (6): `files.reveal` (from another tab, a folder with `expand`, a path outside the
    folder refused), the image panel, a Markdown web link and relative link, a link to a line, and a relative
    image read from the host and drawn by the preview, with a missing one reading "Old diagram (unavailable)"
    (fails without `renderImage`).
  - `files-chat.test.tsx` (4): Add to chat from a row's menu, in the sheet, from a filter result, and none with no session.
  - `files-download.test.tsx` (2): a row's Download saved (the dev entry records saves instead of writing the disk),
    a taken name getting " (1)", none for a folder; the binary state's Download button.
  - `files-reconnect.test.tsx` (6): Files waiting and listing by itself, loading while connecting, a listed tree
    kept and read again (it fails with the refresh off), the "Reconnecting…" mark, a file tab waiting, the filter.
- `nsh test --target web` screenshots, saved under `artifacts/files/` and inspected: `files.screenshots.test.tsx`
  (01 to 08: tree, context menu, filter, source, Markdown preview and source, "+" menu, tab menu),
- Daemon delete: `packages/server/src/server/file-explorer/service.test.ts` (permanent fallback; refuses the root, outside paths and symlink escapes; moves entries with injected macOS `/usr/bin/trash` and Linux `gio trash` runners, including a stand-in `gio` script without a shell; guards run before the command; a failed Trash command is reported and deletes nothing), `observer.test.ts` (`recheckRemoved`), `session/files/files-session.test.ts` (the response, refusals and Trash command through the handler) and `daemon-e2e/filesystem.e2e.test.ts` (delete over the socket, `server_info.deleteMovesToTrash`, Trash command failure and success; a watched file under a deleted folder reports `missing`).
- `logic/filter-keyboard.test.ts` (4): `releaseFilterKeyboard` blurs a focused filter on native only, leaves an unfocused one
  alone, and tolerates no field yet.
- `dev/mobile.test.tsx` (13, headless): Android 412 × 915, iPad 834 × 1194 and 1194 × 834, Split View 375 × 1194 and
  the Mac. Touch-sized toolbars (44 tall, 44 pt buttons; 36 and 20 on the Mac), the file's toolbar and the header's
  file actions in the sheet (copy path reaches the clipboard; Download for the share sheet; no Finder or default app), a long press
  selecting a row and opening its menu (no Finder or default app; Delete in the menu, 44 pt tall, and its
  confirm sheet cancel/delete flow), a filter result opening its file in the
  sheet, a line target scrolled to, the Markdown preview's 12 pt margins at 412 and 375, and the Mac's pointer
  sizes with Reveal in Finder, Open in default app and a folder's Open in Zed (none of them under
  `platform: "android"`, which failed while the gates read `process.platform`). It fails with the touch sizing or the sheet's actions
  taken out. Not checked headless: the viewer keeping the reader's place after a drag (the first application of
  a line target is), and `releaseFilterKeyboard` end to end (the shell unmounts the Files pane when a file opens, so
  the field is gone either way; the function has its own test).
- Real rendering (`dev/mobile.screens.test.tsx`, one run each on the Android emulator and the iPad simulator):
  `artifacts/mobile/android/files-*.png` and `artifacts/mobile/ios/files-*.png`: the file in the sheet, the "…" menu,
  a `.mjs` file coloured by the Editor (`files-native-colors.png`, Android emulator only: keywords, strings and
  the comment have colors; `src/retry/index.mjs` is in `dev/fixture-files.ts` for it), the tree with 44 pt toolbar buttons, a row's long-press menu (Open file, Copy path, Copy relative path, Add to
  chat: no Finder or default app) and the Markdown preview (12 pt margins on the phone, 16 pt on the iPad).
- Not checked by a test through `press`: the headless `press` delivers a press to the view it names wherever the position falls (the same result with the slop taken out), and no ancestor of the toolbar hears presses to aim at it from beside the button. The resolved `hitSlop` values are checked in `src/ui/controls/icon-button.test.ts`; it is NSH's documented `Button` `hitSlop`, passed through; typed and built.
- Dev entries: `dev/Entry.tsx` runs the fixture app with extra files from `dev/fixture-files.ts`. Open a session
  route, then press ⌘L. A test plays the host app: `app.host.send("files.touch", { path, content })` (`content:
  null` deletes), `"files.fail-delete", { error }`, `"files.delete-moves-to-trash", { enabled }`,
  `"files.link", { status }` (the fixture host's connection), `"files.openLine", { path,
  lineStart? }`, `"files.reveal", { path, expand }`. Each file the host reads is recorded in Storage
  (`@hoorse:files-dev/reads`); Add to chat has no composer there, so a stand-in handler records each request
  (`@hoorse:files-dev/add-to-chat`).

## TODO

- Core's `FilesApi` has `delete` for Files; it has no `write`, `create`, `rename` or `duplicate`.
- `requestCloseSidePanelTab` and the kind's `beforeClose` stay in the app; Files no longer registers one.

## Notes for maintainers

- `components/keyed.tsx` (`Keyed`) mounts content once per key. A branch inside a reactive expression is
  rebuilt whenever anything it reads changes, including signals read while its children render.
- `RetainedView` mounts only while its tab is active and keeps the view's scroll position while the other
  mode shows. The Editor reveals a line target once per request (`FileCodeViewEditor`), so a re-read does not undo the reader's scroll.
- The shell mounts the active tab's body only, so opening a file unmounts the Files pane (and its filter, which
  starts empty when Files comes back). `releaseFilterKeyboard` still blurs the field first.
- The tree makes the rows in view only (`Tree`'s `renderItem`), so each row reads its entry through the pane's `rowByPath` map.
- Under `--target web`, the first tree row (and its hover) takes about 5 s to take a pointer step. A screenshot taken while the host is offline also leaves a later connection change
  unflushed until the next input, so those tests end with their screenshot.
