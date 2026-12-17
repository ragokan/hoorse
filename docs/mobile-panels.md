# Mobile panels

Below 600 pt of window width, navigation is a full-width drawer over the session. At 600 pt and up, navigation docks; the dock starts at 320 pt, resizes, and its toggle restores the dock after hiding it. Opening the right [side panel](side-panel.md#column-or-sheet) does not undock navigation. Independently, below 600 pt of **height** (`resolveSidebarNavLayout` in `packages/app/src/features/sidebar/logic.ts`), fold the navigation rows into an icon strip. Preserve order, accessible labels, tooltips, and the footer’s own row.

## Launch and input rules

Keep the menu button available before host connection. On a cold `/` launch, including after process death, keep the drawer closed over a remembered chat even while the host connects. Explicit chat links show the chat. For a cold no-chat composer, reveal the list once host chrome is ready and launch notification intent is resolved. An accepted notification dismisses the drawer even for the current chat. Foreground resume and stale-session recovery preserve the live drawer state.

A left swipe or close button dismisses the drawer. Route changes, including a folder change on the same route, close it too. Archive is the exception: archiving another row from the drawer removes it while the route and the list's scroll position stay, and archiving the open session replaces the chat behind the drawer with the app's archive destination, a new-session draft in its project (`archive-<id>`), while the drawer stays open over it (`keepDrawer`). The compact header menu's Archive still leaves for that new session. When switching from the drawer to a chat with rows to show, wait for those rows.

Allow native opening pans to start inside the session, away from Android’s system Back edge. On browser touch surfaces, reserve opening for the left edge and preserve mouse text selection. Horizontal scrollers own their drags, including the composer track when it cannot scroll. Decide ownership at gesture start; ignore late events after a newer command supersedes a drag. Back, navigation, and a compact/wide switch can supersede an opening drag before it commits; a width change alone must not reset it.

## Android Back

Give sheets, menus, and the fullscreen composer first refusal; the topmost modal wins. Then:

- A user-opened or still-moving list closes onto the screen underneath.
- From a compact chat with the drawer closed, Back opens the list. That list is the Back root for the current selection: the next Back backgrounds the task and preserves state. A selection change ends that root status. This avoids cycling between chat and list or unwinding older chats. If you opened the list yourself over a chat, the sequence is close, open, leave.
- On a wide chat, Back restores a hidden dock and leaves focus mode. Other screens use route history; an unhandled Back at its root backgrounds the task.

The listener (`MobilePanels.tsx`, `androidBackAction()`) exists only while the chain has something to do. At the root of Back there is none: a task the launcher started leaves through the system's own Back, with its back-to-home animation, and any other start leaves through `moveTaskToBack(true)`, because NSH’s default `BackHandler.exitApp()` can finish a root activity launched from a link or notification on Android 12+, losing state. See [Android Back](android.md#hardware-back) and [predictive back](android.md#predictive-back).

## Native retention

Keep retained roots in stable sibling order, independent of eviction order. Bound default sidebar groups: the hidden drawer stays mounted to preserve scrolling, and offscreen rows still cost native memory. Project rows follow the catalog while hidden. Status groups must be ready to draw before the opening drag commits; gate the status subscription, not group construction. When reusing rows, account for sort and drag props as well as node identity.

List root sessions only, with child status rolled up. Opening a child, even across folders, goes to its root’s side panel. Preserve group expansion defaults. Hold first placement only for reads that can change it: a folder holds its branch, a project read its host. Time out the hold independently of the read so late data can still apply. After the first verdict, reconnect must not hide retained rows, even with the drawer closed. Do not auto-scroll the native list to its selected row.

Use `RetainedPanelActivity` when a wrapper already owns visibility; activity also depends on the enclosing panel. Use `useRetainedPanelActive` to pause hidden work, including timers and polling. [Shared motion clocks](running-indicators.md#the-rule) stop when their last active consumer leaves. Retained reads follow until first shown so previews can fill, then freeze at their last shown value while hidden. Machine reads only on its focused route while the app is active and the window is visible; it must not hold a host subscription or sampler. Hidden geometry is not a compact layout; follow the [measurement rules](coding-standards.md#retained-panel-measurements).

## Verification

Exercise interruptions and settling in layout tests. On a native device, check launch and Back ordering, task-state retention, fast flings, rotation, compact/wide switches, nested scrolling, cross-paragraph selection, and stable retained roots. Synthetic swipes do not validate native fling behavior.
