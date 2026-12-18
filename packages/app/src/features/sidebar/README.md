# Sidebar and navigation

The left sidebar: the nav rows, the "Sessions" header, sessions grouped by status, row visuals and
states, the row menu, host callouts,
skeleton and empty states, the footer, host badges, the session shortcuts and the Dock badge.

The view is fixed: grouped by status, newest activity first inside a group, every host and
project listed, each row with its title, its branch, project and host, and its last activity. There is no
display menu, project grouping, sort, filter or manual order, and nothing saved for them (loading clears
`core.sidebar.v1` and the three removed device settings).

The list shows top-level sessions only (a subagent's status rolls up onto its
parent's row, `rollupSessionStatus`: an idle parent with a working child is "Waiting"); there is no
disclosure chip, child row, indent or reveal-ancestors. The nav rows are fixed (New session, History, Automations, Machine; the footer's Usage pin), and nothing reads Settings › Sidebar. A row press warms its session (`warm.ts`: an 80 ms press, or the tap, opens its timeline for 2 s, which shows the page kept for it and
reads it). Opening a phone's drawer pulls each host's newest chats (`pullSidebarChats`, `HostStore.pullRoots`). A connecting or idle
host's dot is a neutral ring (`components/marks.tsx`, `border-[1.5px] border-foreground-muted`).

## Use

```ts
import { registerSidebarFeature } from "./features/sidebar";
const off = registerSidebarFeature(); // the sidebar in the shell's sidebar slot
```

The sidebar registers its actions while it is mounted (the shell keeps it mounted while the column
is collapsed): `session.new`, `session.archive`, `session.mark-done`, `session.rename` and
`session.navigate.index|previous|next` (Cmd+1…9, Cmd+[ / Cmd+], ids and keys from
`src/app/actions/defaults.ts`). The row number badges follow the shell's `shortcutBadgesVisible()` (⌘ held
without ⇧ for 150 ms).
`session.new` (Cmd+N) runs the palette's `startNewSession(core)` (root-registration.tsx `startSession`):
on a host's route, New session on that host in the route's folder; elsewhere the host chooser (one
host is taken at once, none opens Add host). The New session nav row opens New
session in the route's folder (New session's Project picker lists every project of the host). Off a host's route the row opens on the sidebar's host (the host Usage shows, else the oldest by `hostsByAge`). Add project (footer, empty state) opens the
add-project flow; the chosen folder opens its `folder` route (`buildHostFolderRoute`). With no host, the empty
state's Add project and the New session row open Add host (`openAddHost` from src/features/hosts). The footer's Hosts button runs the shell's `hosts.open` with itself as the anchor (the hosts feature's host picker); while no feature registers that action it opens
Settings › Saved hosts. A row whose folder lies in a project's worktree offers Remove worktree… before Archive ([New sessions](../../../../../docs/agent-lifecycle.md#new-sessions)). Project settings and Hide project live in Settings › Projects (a project's header row, which had
them, is gone with project grouping). A hidden or throwaway project has no rows here (`groupProjectSessions`);
its sessions stay in Command Center search. The footer's
rows mount the usage feature's `UsageSidebarItem`, one per visible footer item.

## The list

`SessionList` is one NSH `List` over the display index (`buildSidebarEntries`): each group's
header, its previewed rows (top-level sessions only) and "Show more" / "Show less"; a header's own 12 pt top
(14 on touch) is the break between groups, as in the mockup. Collapsed groups show only their header (no rows,
no "Show more"), except Done, which keeps the selected session's row in view under its header (the route's session,
else the remembered one; `collapsedGroupPreview`), so the user sees where they are. A header holds its label and, at its right end, the group's row count (`meta`, muted, tabular,
never under 12 pt); `StatusGroupHeader`'s accessibility label is `<label> group` when open and
`<label> group, N session(s)` when collapsed. Done (`status:done`) starts collapsed on every launch,
platform and host; every other group (Pinned, Unknown included) starts open. A header tap toggles the group for
the rest of the run (`SidebarPrefs`, memory only; see [core](../../core/README.md)). Cells are
recycled: rows reset their hover and menu state when they show another line (`onRecycle`), and row
actions pin their session before awaiting. Lines are keyed (`status:`, the row key,
`more:`), so inserts above the viewport keep the visible rows in place. When the
selected session changes and its row is not fully visible, it scrolls to the middle
(`scrollToIndex`, viewPosition 0.5); a scroll drag cancels a pending reveal.

## Pins

"Pin to top".
Pins come from the host's OpenCode marks snapshot and discovery updates. Pin appears when
the snapshot answers. During reconnect the last pins stay in place. The Core hoists pins
out of projects into a leading Pinned group with no Show more row (the host allows at
most 20). Marking a pinned chat done unpins it (`HostStore.markDone`). The row shows a muted pin in its meta line and an Unpin chat hover control on
desktop. Pin / Unpin sits after Rename and Open in file manager, before Archive.
On hosts that support ranked pins, Move above and Move below follow Unpin where the merged list has a
neighbour in that direction. The sidebar computes the new rank across hosts and saves
it with the host that owns the pin.
The shortcut `session.pin` (Cmd+Ctrl+Shift+P, Ctrl+Shift+P off
macOS; Help row "Pin chat" after "Archive session") toggles the selected chat, registered by the sidebar with its
other session actions. An archived chat is never pinned (the plugin clears the pin on the archive event; the row
ignores one it reads before that).

## Verified

- `nsh check`: no errors in this folder.
- `nsh build src/features/sidebar/dev/Entry.tsx -o .nsh/sidebar-out` passes.
- Headless tests (each run on its own):
  - `logic.test.ts` (11): group preview (seven rows, active roots, the selected row hoisted), active roots,
    meta items, project initials, nav layout, session
    targets (order, collapsed groups, jumps, wrap), collapsed group accessibility labels, branch (the settled rule, `withDescendants`, the Dock badge
    count, host badges and availability are the Core's now, tested there); the list's status lines, the row
    backdrop.
  - `dev/list.test.tsx` (16): sessions under the nav rows and header, press → route and
    selected state, top-level only (no disclosure chip or subagent rows; the parent
    row reads "Waiting" while its subagent works), row hover (kebab), Done collapsed at
    start with its count, the selected chat's row kept under it, and one tap opening / closing it while other
    groups stay open; a collapsed group's count position, style and 12 pt floor.
  - `dev/menus.test.tsx` (10): the kebab menu (Copy session ID), the context menu (Mark as read clears
    Ready to review), Mark as done, Mark as unread (before Mark as done; the row turns Ready to review and the
    menu offers Mark as read), Rename in ui's `InlineTextField` (Enter saves, Escape cancels), Archive with nothing running (no
    question) and with running work (Cancel keeps, Archive removes); descendants archive with the session; Rename from the kebab and from the context menu takes the focus with the title selected.
  - display preferences (two tests in `dev/states.test.tsx` below): no display menu (Sessions is its label alone); a saved grouping, sort, filters, manual order
    and display settings change nothing (Status grouping, the row items, the timestamp and the session title).
    `src/core/stores/small-stores.test.ts` and `src/app/settings/device-settings.test.ts` cover clearing the stored
    values on load; `small-stores.test.ts` also covers Done starting collapsed and a toggle flipping the effective state.
  - `dev/nav.test.tsx` (14): nav rows route and selected state, hover shortcut,
    strip layout under 600 pt and back, footer (Add project opens the flow and the chosen folder's
    route; Settings, Hosts falling back to Settings › Saved hosts), the Usage pin (one line at a constant 32 pt on every platform, with a 44 pt touch press area --- mark and figure per source, the window name and bar only for a single source; opens the Usage modal, as the Usage icon does),
    Cmd+1…9 and Cmd+[ / ], Cmd+Shift+D / Cmd+Shift+A, shortcuts while the sidebar is collapsed; Cmd+N
    on a session route (that host and folder), off a host's route with two hosts (the chooser, then the
    chosen host) and with one (at once); the New session row in the route's folder, and off a host's route on the oldest host
    or, with one saved, Usage's host.
  - `dev/states.test.tsx` (6): skeleton while loading, No projects yet + Add project (the flow), the sync-error
    callout (Retry, Host settings), no callout for a disconnected host, Show more / Show less, the
    selected row hoisted past the preview.
  - `dev/virtual.test.tsx` (6), over the "large" fixture (538 sessions): only rows near the viewport
    are laid out (under 40 of 440 idle), scrolling binds and releases rows, Cmd+] and Cmd+1 bring
    the selected row into view, a row opened while scrolled away comes back, Show more on an 80-row
    group lays out only what is in reach, a session created above the viewport leaves the visible rows
    where they were.
  - `dev/hovercard.test.tsx` (4): the card's title, host, branch and folder (`~/code/aurora`), right of
    the row; Copy path; closes when the pointer leaves; stays shut while the context menu is open.
  - `dev/pins.test.tsx` (8; one checks that a Pinned group folds no row): Move above and Move below from a pinned row's menu (only toward a neighbour; a lone pin and a daemon without ranked pins neither; `mobile.test.tsx` does it from the phone sheet); Pin from the row menu (the Pinned group first, the pin on the row, the rows below in
    their order; a second pin of another status leads; Unpin from the menu and the hover control), the Pinned
    group collapsing like any other, the pinned row leading the Cmd+1 numbering, the Cmd+Ctrl+Shift+P
    shortcut toggling the selected chat, and a refusing daemon (no Pin item, no pin button, the shortcut inert,
    the list unchanged). The Core's `src/core/stores/session-pins.test.ts` (7) covers the ordering, the archive rule,
    the status / project / host groupings of the row list, set and unset through the daemon, the refusing daemon, a reconnect's
    re-subscribe, and the pinned rows keeping their array across a catalog change.
  - Command Center: `src/features/palette/dev/palette.test.tsx` (15) and `integrated.test.tsx` pass.
- Dev entry: `dev/Entry.tsx` is the shell over the fixture Core. Storage key
  `@hoorse:dev/sidebar-scenario` picks "default", "sync-error", "loading", "empty", "many" or "large"
  (`dev/large-fixture.ts`; in it, the host event `dev.sidebar.insert` creates a session).

## iPad and Android

Branches of the one sidebar ([mobile.md](../../../docs/mobile.md)), from `isTouchPlatform = isNative || isCompact`
(`touch.ts` `touchLayout()`):

- **Rows on touch** (sidebar-workspace-row.tsx): the kebab always shows (32 pt, 18 pt icon, `hitSlop` 8, `KEBAB_CLASS`
  by `sizingClass`), the trailing time doesn't, no shortcut badges on iOS and Android.
- **No hover card** on iOS, Android or the compact layout (`SessionHoverCard`: hover-card.tsx `!isWeb`,
  workspace-hover-card.tsx compact). A tap on the title opens the session. This is the iPad bug, where a
  press opened the card instead (regression: `dev/hovercard.test.tsx` compact case).
- **Rename on touch** (useRowRename `!isTouchPlatform`): `components/RenameSheet.tsx` (AdaptiveRenameModal: the
  card from 600 pt, the sheet below), opened through `RenameState.sheet`, mounted inside the sidebar's view.
  The slot outlet runs the sidebar once, so opening it re-renders nothing else (src/app/slot-outlet.test.tsx).
- **Compact drawer** (left-sidebar.tsx MobileSidebar): `SidebarCloseButton` ends the first nav row, and every
  row calls `showMobileAgent` before it navigates. src/app owns the drawer (`MobilePanels`), its
  safe areas, and closes it when a route opens.

Tests: `dev/mobile.test.tsx` (Android 412×915; iPad 834×1194, 1194×834, Split View 375×1194; scenario "many-running"),
`dev/switch.test.tsx` (Android 412×915 on a manual clock, `dev/SwitchApp.tsx`: a kept chat and a chat left while it runs
open with their rows; a chat never read loads),
`dev/sidebar.device.test.tsx` (`scripts/device-test.sh ios|android`: title taps, row menu, rename sheet,
Command Center, screenshots under `artifacts/mobile/<platform>/`).

Touch gaps:

- sidebar/navigation.tsx `holdsDrawer`: `openSidebarSession` keeps a phone's open drawer over a switch to a chat
  that shows rows at once (`HostStore.showsAtOnce`: open with rows, kept live, or settled with a page in memory or stored
  at its catalog entry; `holdMobileDrawerUntilShown`); the session screen releases it in the commit that shows its
  history, and the shell's 100 ms cap closes it otherwise. A chat with nothing to show opens at once on "Loading
  conversation". Opening the drawer pulls the newest chats and reads their kept pages into memory, so the chat a tap
  opens draws them in its first frame (src/core/README.md › Phone chat switching).
- The drawer shows its rows, status groups and a group's live rows past its preview while it is swiped open or
  closed: nothing in the sidebar's model waits for the drawer to be active.
- left-sidebar.tsx `SidebarCalloutSlot nativeOnly`: `Sidebar.tsx` `SidebarCalloutSlot` draws the shell's
  `activeSidebarCallout({ nativeOnly: isNative || isCompact() })` above the footer, with the X unless `dismissible: false`
  (`dev/states.test.tsx`, scenario "callouts").
- The row menu's sheet is titled "Session actions" (`sheetTitle`). Rename is src/ui's `RenameDialog`
  , shared with hosts.
- The title-tap bug didn't reproduce with the headless press or the device driver (iPad simulator, Android
  phone): both opened the session before the fix too. The driver seems to bypass UIKit's gesture recognizers.
## Gaps

- Not verified headlessly: the press's warm 80 ms in (its effect, the rows in the switch's first frame, is
  `dev/switch.test.tsx`).

- Not verified: an inline rename whose row scrolls out of reach while editing (its cell is recycled).
- The Hosts button needs the hosts feature to register `hosts.open` (the host picker); until then it opens
  Settings › Saved hosts.
- Add project's chosen folder opens the `folder` route (the session feature's folder screen).
- Shortcut badges: the shell sees ⌘ only through key events from a focused view and pointer moves (see
  src/app/README.md › Keyboard state); a held ⌘ while a native text input has the focus and the pointer is outside
  the window goes unseen.
- Host badges read each host's appearance from the Core's `HostRegistry` (`entry.appearance`); the hosts feature's
  appearance editor must write there for a change to show.
