# Command Center (palette)

The ⌘P Command Center. It covers:
- the dialog, tabs and ranking
- folder, session and action rows with query highlights
- the Files tab and scope (folder file search)
- the keyboard (Tab, Shift+Tab, Up, Down, Enter, Escape, Backspace)
- the palette's own contributions (surfaces, Mark All as Read, Mark as done, folder and
  session actions), titled and iconed from src/app's action catalog (`DEFAULT_ACTIONS`, `logic/catalog.ts`:
  "Add project" for ⌘O, "Keyboard shortcuts", "Copy session ID", "Copy branch name" with the copy icon,
  "Restoring..." / "Marking as done..." pending titles)
- a pasted session reference (`logic/session-id.ts`, `session-id-lookup.ts`): a bare `ses_…` ID, an
  `@session:` mention, an `opencode://session/…` link or a Hoorse `hoorse://h/<host>/s/<id>` link alone in the
  query lists only the "Session ID" section, one row per connected host that has it (host, folder,
  "Archived"); Enter opens it (an archived one read-only). Otherwise a notice: "Looking up the session...",
  "No session with this ID on <host>." / "on your hosts.", "This link's host isn't saved on this device.",
  "Couldn't look up the session on <host>: …".
- loading: while a source is still resolving (a contribution's
  `loading`, the folder list, archived sessions on a query, a session lookup) the selection follows the first
  row; an equivalent re-registration keeps its listed row (`registry.ts` `sameValue`, ignoring `run`)
- live updates: once a list has settled, its rows keep their order until the query, the tab or the palette
  changes (`keepResultOrder`), and `highlight()` is called only for a row Command doesn't already highlight. NSH's
  `Command` scrolls to the highlighted row whenever its place changes, which would pull a scrolled list back

Register it once at startup:

```ts
import { registerPaletteFeature } from "./src/features/palette";
registerPaletteFeature(); // command-center.toggle (⌘P), command-center.files (no default key), the overlay (registerOverlay)
```

Opening reports to the shell (`setCommandCenterOpen`), so actions with `commandCenter: false` stand down
while it's open.

## Contributing rows from another feature

Call this in a component body while the surface is live; the registration ends with the component:

```ts
useCommandCenterActions({ sourceId: "composer", enabled: () => true, actions: () => rows, loading: () => false });
```

`loading` (optional) keeps the Command Center's selection on its first row while the source resolves.

Builders for feature contributions are exported:
- `buildChoiceContributions(groups)` with `AGENT_CONTROL_GROUPS` and `modelChoicePath`, for the composer's
  agent, model and effort choices

The git rows (`buildGitContributions`) and the terminal/changes folder rows do not exist.

Folder and session rows dispatch shell actions (`runAction(id, { source: "palette" })`). Each row is listed
only while some feature registers its action.

## Hosts and Usage

- **New session** (`startSession`) opens on the route's host, in the route's folder. Off a host route it calls
  add-project's `chooseHost(core, { title: "New session", onChooseHost })`: with one host it opens at once, with
  none it goes to Add host.
- **Host-scoped surfaces** (host settings pages) that resolve to several hosts ask the same way, limited to the
  eligible hosts. Their hosts are the Core's `hostsByAge(core)` (root-registration.tsx sorts by `createdAt`), so a
  choice prefers the oldest.
- **Hosts** runs the shell's `hosts.open` (the hosts feature's host picker, as a sheet without an anchor); while no
  feature registers it, Settings › Saved hosts opens instead.
- **Project settings** opens `{ kind: "settings", page: "projects", hostId }`, the Projects list (there is no project page).
- **Mark as done** lists while the session allows it and its subtree is quiet (`canMarkNodeDone`, the quietness rollup).
- **Usage** runs `usage.open` and is listed while that action is registered.

## Rewind latest turn

`rewind.ts` lists two rows: "Rewind latest turn" and "Rewind latest turn and
files", `undo-2`, subtitle "This action cannot be undone", group `rewind` (rank 1.5), shown on a query or the
Actions tab. They list for the session on the route while its screen holds the timeline open, and only when:
- the route isn't History's read-only open and the session isn't archived;
- the host is connected and the session exists and isn't running (`sessionIsRunning`, the stream's `running`);
- no revert is staged and the host isn't syncing (`canOfferLatestRewind`);
- the chat pane has the focus (`paneFocused(activeSidePanelScope(), "chat")`) and no session action is pending;
- the host's snapshot and the timeline are ready;

and the session screen on that session offers its rewind (`openSessionRewind` from src/features/session: the
screen's `revertUserMessage`, the handler the timeline's rewind menu runs). The screen offers it while the session takes writes (connected, leased, read, not archived or
deleted, the OpenCode service ready and connected with no version mismatch), its composer isn't sending a prompt and
no turn runs. The target is `timeline.latestRewindTarget()` (the newest user prompt, not a sub-agent's, an
automation's or a blank one). Pressing one checks the target again, asks `rewindConfirmation(files)`, checks once
more (`LATEST_TURN_CHANGED` as a toast when a new turn came in meanwhile), then runs that handler, as the rewind menu
does: `host.rewind(sessionID, messageID, files)` as the session's "Rewinding" action (`runSessionAction`: one at a
time, a failure is the session's action error, the staged-revert notice hides while it runs), then the prompt back
into an empty composer, the stream scrolled to the bottom and the composer focused. The rows are the palette's own;
the timeline registers none, so they list once.

## Testing

Run a file with `nsh test <file>` from `packages/app`; [testing](../../../../../docs/testing.md) owns the runners. `dev/palette.test.tsx` drives the Command Center through the UI, `dev/integrated.test.tsx` runs it over the fixture app (host choice, Usage, Rewind latest turn, the touch layouts), and `logic/` and `palette-logic.test.ts` hold the unit tests. Dev storage `@hoorse:dev/palette-pasted` = `"1"` seeds an OpenCode-shaped session ID, and `@hoorse:dev/palette-session` = `"unsupported"` / `"stopped"` makes the session screen refuse writes.

- Dev entry: `dev/Entry.tsx` runs the fixture app with the palette, History, the shortcut help and the sidebar.
  Build box (the fixture's second host) stays offline: History's host filter retries offline hosts as it opens,
  and the fixture link would connect on a retry (as automations' and usage's dev entries do).
  Files come from `dev/fixture-files.ts`. Storage `@hoorse:dev/palette-files` = `"error"` makes the search
  fail. ⌘⌥P runs `command-center.files` (dev only).

## iPad and Android

- **Compact iOS and Android** (command-center.tsx `showBottomSheet = isCompact && isNative`): a src/ui
  `BottomSheet` at 60% / 90%, 0.52 backdrop, `keepsKeyboard`; the header, tabs, notices and list fill it. Other
  layouts, the iPad included, keep the panel.
- **Compact rows** (list-metrics.ts `compact`, a 12 pt inset): 44 pt single-line rows.
- **No "Keyboard shortcuts" row** on iOS and Android (`useHardwareKeyboardPresent` is always false there), and
  **no shortcut chips** in rows (src/ui's `Kbd`, as components/ui/shortcut.tsx, draws nothing without a hardware
  keyboard).

Tests: the touch layouts in `dev/integrated.test.tsx` (Android sheet, iPad panel, the Mac keeps both), and the Command Center step of
`src/features/sidebar/dev/sidebar.device.test.tsx`.

The sheet's field is a `BareInput` in src/ui's `BottomSheet`, which acts as a `BottomSheetTextInput`:
NSH's sheet rests at its largest snap point standing on the keyboard while the field has it (gorhom's
`keyboardBehavior="extend"`) and goes back once it hides (`keyboardBlurBehavior="restore"`).
## Gaps

- **Integrated fixture**: a query on a session route there searches the fixture transport's `GET /api/fs/find`;
  where it serves none, the error row shows ("Error: …"), as intended.
- **Mark as done** shows the error message as a toast. The busy and pending-input cases
  aren't told apart.
- **Agent control rows** appear once the composer registers them.
- **Folder loading**: the panel directory resolves synchronously. `foldersLoading` reads each host's `host.foldersLoading()` (a connected host
  whose projects or control folder haven't answered their first read).
- **Session lookup** goes through `host.findSession` (opencode/index.ts `findSession`): a 404 reads "missing", and so
  does a session the host's event stream reported deleted, before the read or while it was in flight.
- **Archived sessions**: a query on All or Workspaces searches archived sessions too (History's archived loader);
  a pasted ID that is archived opens read-only.
