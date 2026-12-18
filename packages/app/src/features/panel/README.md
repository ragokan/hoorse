# Panel

The side panel's chrome. The shell (`src/app/panels`) owns the column,
the tab store, the close request and tab persistence per scope. This feature registers the tab row into `SidePanelTabRowSlot` and the compact sheet's file
actions into `SidePanelHeaderActionSlot`.

```ts
import { registerPanelFeature } from "./src/features/panel";
registerPanelFeature(); // src/features/index.ts does this
```

## What the panel does now

- **Files and Git are the fixed tabs.** Git follows Files directly and is never closable; Work, when its session has
  content, follows Git. Closable tabs follow in the order they opened. Files are read-only, so no tab is ever modified:
  there is no modified dot and no unsaved-changes close prompt.
- The "+" menu has one item, **New Side chat** (`session.side-chat`). When disabled, its description follows the
  action's `reason` even while the menu is open. If the action is absent or removed, the item is disabled and says
  "No main chat to fork". When enabled, it has no description and invokes the action with source `menu`.
- A file tab shows its Material file icon, name and path tooltip. Its menu (`file-tab` test ID prefix) uses the
  Files tree's shared actions (`FileTabMenuItems`, `FILE_ACTIONS_MENU_WIDTH` from the Files barrel): Reveal in Files
  shows the file in the tree; Copy path and Copy relative path are also available. Reveal in Finder and Open in
  default app are Mac-only. Tab menus offer no Rename, Delete or Duplicate, and other tab kinds have no menu.
- Closing goes through app `requestCloseSidePanelTab`. The kind's `beforeClose` may keep the tab; fixed tabs (Files, Git,
  Work) register none and cannot close.

## iPad and Android

One component with branches, never a copy for phones. Read `src/app` platform facts (`isCompact()`, `isNative`)
inside JSX or `If`; sizes come from `src/ui` (`IconButton` `compact`). The shell owns the container: a column on
wide Mac and iPad layouts, a sheet on phones, in iPad Split View and in narrow Mac windows.

- **Tab row:** tabs are 28 pt tall and scroll horizontally. For closable tabs, ui `Tabs`
  (`src/ui/controls/tabs.tsx`) shows the 20 pt cross with 4 pt hit slop without hover on iOS, Android and layouts
  under 600 pt. On a noncompact Mac it appears on hover. There is no middle-click close or special hiding of the
  cross at a clipped row edge.
- **Menus:** right-click a file tab or long-press it on touch (ui `ContextMenu`). The "+" stays 28 pt square, with
  a 14 pt glyph normally and 20 pt with compact sizing. Both menus present as sheets on phones. The "+" popover
  has a 200 pt minimum width. Its pointer tooltip uses the 300 ms toolbar delay; tooltips are suppressed while the
  menu is open and are not shown on touch.
- **Sheet header:** `file-sheet-actions.tsx` shows the 44 pt touch "File actions" … button (`file-sheet-actions`)
  only for a file tab while `sidePanelSheetVisible()` is true. It opens the same file actions (`file-sheet-*`) in a
  sheet on phones or a 240 pt popover on iPad. The column has its own file toolbar, so the button disappears on
  handover to the column and returns when the file sheet is visible again.

## Verified

Use `app.host.send("files.side-chat", { reason })` to register the Files fixture action for `dev/new-tab-menu.test.tsx`.
`src/features/files/files.test.tsx` covers preview replacement; the `files-reconnect.test` tests in `src/features/files/files.entry.test.tsx` cover a tab waiting for the host.

Use `dev/mobile.test.tsx` on the Files fixture to check the Split View handover and the close cross's frame and press.
Headless styles do not report class opacity. To verify the cross is drawn on both active and inactive file tabs,
run the Files feature's `dev/mobile.screens.test.tsx` on the Android emulator and iPad simulator, not on physical devices.

## Other tab kinds

The row renders Session, Side chat and `/btw` tabs generically. Their features register the kinds in the shell's
registry (`session/side-chat.tsx`, `composer/side-question.tsx`; app `registerPanelTabKind`). The row reads
`tabIcon`, `tabTitle`, `tabTooltip`, `tabUnread` and `tabStatus` and never marks the active tab unread.
