# Session

`SessionScreen.tsx` is the session route's screen: the header, the states without a session, the timeline
(`src/features/timeline`) with the pending permission and question cards at its end, the notices, the composer
(`src/features/composer`) and the archived callout in the composer's place. `FolderScreen.tsx` is the folder route's
screen: the same header over an empty chat, behind the route gate. Side chats show as tabs in the folder's side panel.

`registerSessionFeature()` registers both screens, the `side-chat` and `session` panel tab kinds and the open chat's
read, and returns their remover.

The open chat is read while it shows (`OpenSessionRead`, a registered service; contexts/session-context.tsx): while the
app is actively visible and the routed session's host connected, Core's `startReadingSession` views its root up to its
completion and clears the manual unread mark it found on entering the route. Refocusing the window or reconnecting
resumes the same route entry, so a mark set after it stays.

`openSessionRewind({ hostId, sessionId })` (reactive) is the rewind the session screen on that session offers now
(`revertUserMessage`; the timeline's rewind menu runs the same one), or undefined while no screen shows it, it takes no
writes (`sessionAllowsWrites`: the lease, the OpenCode service, a version mismatch), its composer is sending or a turn
runs. After the rewind it puts the prompt back into an empty composer, scrolls the stream to the bottom and focuses the
composer. It is for the command center's "Rewind latest turn" rows (src/features/palette/rewind.ts), which add the
stream's own gate (no staged revert, no re-sync, the chat pane focused).

## Session screen

- **Session record.** `timeline.info()` (the live catalog) is the record. For a session the catalog doesn't list, such
  as an archived one, the screen reads it with `host.api.getSession`. A 404 there, or a timeline read the host answered
  it doesn't have (`timeline.notFound()`), shows "Session not found".
- **Lease** (`useSessionDemandLease`): while the app's data is active (`appDataActive()`) and the session's record is
  known (it names the folder), the screen leases `{ sessions: [id] }` on the host's event stream (`host.lease`). The
  live folder has a lease of its own, so a folder the host refuses as gone is rolled back alone and the session stays
  leased; the folder is left out once its identity says it is missing. Writes follow the session's lease.
- **Reads and reconnects.** A read the connection ended (Core's `isConnectionEnded`) is no failure: it stays loading
  and reads again once the host is back, so "Failed to load session" doesn't show while a host reconnects. A failure the
  host answered shows as the inline card with Retry.
- **Sync toasts** (`TimelineSyncStatus` in `states.tsx`): the chat's `timeline.syncState(active)` in Core's words
  (`TIMELINE_SYNC_LABELS`). `active` is true while the chat is on screen, its panel tab showing; the sync state is null
  for an archived session, which the screen reads on its own. "Loading conversation" (a chat that hasn't shown its
  history read while the host and its OpenCode are reachable) and "Reconnecting" (the host or the event stream lost, and
  the catch-up read after it) show at once. "Updating messages" (a read that checks a chat already shown) waits
  `UPDATING_TOAST_DELAY_MS`, so a check that finds nothing never flashes. A quiet state (a repair the host starts, a
  chat this client created, a stream lost while the app was hidden) shows only once it outlasts
  `QUIET_TOAST_CEILING_MS`. Core latches "history shown" itself.
- **Writes.** Replies go through `host.replyPermission`, `host.replyForm` and `host.cancelForm`. Cards and the pool
  resume's Cancel may write when the host is connected, the lease is active, the session is read, not archived, not
  deleted, and the OpenCode service allows it (`sessionAllowsWrites`, `serviceAllowsWrites`): no tunnel version mismatch
  (`host.versionMismatch()`), and the service (`hostOverview(host).opencode`) read and connected. A service that is
  unavailable or still being checked takes no changes. The composer takes the same gate (its `writable`), not only the
  host's connection.
- **Question drafts.** A half-answered question (its options, Other text and page) outlives its card, which unmounts
  with its chat: the drafts live in a module store (`src/features/timeline/cards/form-drafts.ts`), as the composer's
  do. `SessionScreen.tsx` settles them against the ready pending read, so a form answered elsewhere drops its draft and
  one re-created with the same id starts clean. `form-drafts-service.tsx` drops a removed host's drafts; a host list
  that starts empty and fills in clears nothing.
- **Paths.** Paths a tool call or link names go through the shell's `openPathLink`: a file opens as a side panel file
  tab, a folder inside the session's folder is revealed in Files, a path outside it opens the host's folder route.
  Pending opens are cancelled with the screen (`cancelPathLinks`).
- **Notice order** above the composer: the OpenCode service (the tunnel's version mismatch message, else the "older than
  tested" banner), a scheduled automatic Claude resume with "Cancel automatic resume", a read failure, "This folder no
  longer exists.", a refused lease (`session-lease-error`), a staged revert (hidden while the session's "Rewinding"
  action runs), then the permission and question cards. The queue controls belong to the composer.
- **Automatic resume.** The notice holds Core's read (`host.poolResume(id)`, re-read on the session's execution and
  inbox events) while it shows, and the app's return to the screen reads every shown one again (`refreshPoolResumes`).
  Cancel runs as the session's action "Canceling automatic resume" (`host.cancelPoolResume`; disabled while another
  action runs).
- **Rewind and fork** (the timeline's menus, through `TimelineEnvironment` `rewind` / `forkTurn` / `actionPending`):
  - Offered while the session takes writes and its composer isn't sending (`actionsWritable`). A rewind also needs
    `host.canRewind` (no turn running). The fork menu hides while an action other than a fork runs (`FORK_ACTIONS`).
  - "Fork with transcript" (`host.forkTranscript`) prepares a fresh New session draft of its own
    (`prepareNewSessionDraft`: "Chat history.txt" and `buildDraftAgentSetup`'s setup, the composer's agent, model and
    permissions, else the session's own; none of the host's default draft) and opens its route
    (`{ kind: "new", folder: <session folder>, draftId }`).
  - A failure is the session action's error, shown by the composer (`resolveComposerSendError`); a toast only while no
    composer shows the session's errors.
- **Unarchive** (the archived callout) restores the branch as History does (`host.unarchiveBranch`: the session, then
  its archived children). A failure before the session is back shows under the button; a child's failure after it is a
  toast.
- **Tracks bar.** The composer's tracks bar floats over the transcript's bottom edge. While it shows (`Composer`
  `onTracksChange`, and the session isn't archived), the transcript keeps `COMPOSER_TRACK_TAIL_CLEARANCE` under its last
  row and Scroll to bottom sits `COMPOSER_TRACK_CONTROL_CLEARANCE` above its bottom (opencode-session-stream.tsx
  `trackClearance`).
- **Outline rail lane.** While the chat outline rail shows, the composer's lane (`session-composer-lane`: the composer
  with its tracks bar and dock, or the archived callout) takes the chat column's gutters in place of its own 16
  (column.web.ts `[data-chat-rail-lane]`). The lane pads by the gutters minus `CHAT_COLUMN_BASE_GUTTER`, because the
  composer and the callout keep their own `px-4`.
- **Header** (`WorkspaceHeader`, shared by both screens). Wide, it sits inside the shell's `FocusModeHeader`: in focus
  mode the focus mode bar ("Exit focus mode") takes its place. Compact: see "iPad and Android". Its right side is the
  shell's `WorkspaceHeaderEditorSlot` (props `{ scope, session }`; `session` is null on a folder; the default is the
  shell's Open in Zed button, `FolderEditorButtons`), then a session's New Side chat and the shell's
  `SidePanelToggle`. Only a session's menu adds "Copy session ID". "Copy branch name" follows the folder path while the
  folder has a current branch (`useVcsInfo`: OpenCode's `vcs.get` through `host.git.info`, read while the host is
  connected; a session's also needs the `git` provider).
- **Side chats** (`side-chat.tsx`):
  - **New Side chat** (the header button, hidden on an archived session; the panel's "+" menu; the `session.side-chat`
    action) forks the session as "Forking Side chat" (`host.openSideChat`: fork, title "Side chat", the
    `side-chat.open` annotation) and opens the fork as the panel's selected tab. With the side panel focused on a Side
    chat, the action forks that Side chat instead. It is disabled, its reason as the tooltip, without the session's
    folder, while the session takes no writes, while another action runs and before the first text reply. The action
    registers the reason (`sideChatReason`) as `reason` in `ActionSpec`, which is how the panel's "+" menu shows it
    under New Side chat.
  - A `side-chat` tab (title: the fork's title, "Side chat" until renamed; the OpenCode glyph; not persisted) shows the
    fork's chat (`SessionView` in `panel` mode: no header, the panel's folder, read while the tab shows). Its stream
    hides the history it inherited (Core's `sideChatCreatedAt`). While it shows and the user works in the app, its
    completion is acknowledged (`host.api.view`, the completion watermark only).
  - The tab's marks (`tab-presentation.ts`): `unread` when the fork's reply finished after it was last looked at and
    neither it nor a subagent of its still works (`hasUnreadCompletion`); `status` from the session's activity (needs
    input, running, usage limited, failed; done is no mark).
  - Closing the tab archives the Side chat (`host.closeSideChat`: asks first when work stops or subagents go with it),
    then drops it from the list. Declining keeps the tab.
  - The session's annotation is the tabs' source of truth (`SyncedSideChats`): while the session shows, the folder's
    panel has exactly its Side chats as `side-chat` tabs ("Open Side chats could not be loaded." on a bad annotation).
    The panel is per folder, so the session on screen keeps the folder's `side-chat` tabs to its own list: another
    session's tabs leave as it opens and come back with it. A folder route keeps the last session's Side chat tabs.
  - `/btw` and `/side` belong to the composer.
- **Session tabs** (`registerSessionTabKind` in `side-chat.tsx`): the shell's `openSessionInSidePanel` (a subagent's row
  in the composer's tracks, the parent pill) opens the session as a `session` tab in the route folder's panel instead
  of its route. It is the Side chat's panel: `SessionView` in `panel` mode, its parent the route's session, none when
  the session works in another folder (`independent`; then it uses its own folder). One tab per session
  (`resourceKey`), titled the session's ("Untitled session" without one), kept across launches, closed without asking;
  `status` as a Side chat's, no `unread`.
- **Unreachable host.** An offline or failed host shows the shell's `WorkspaceUnreachable` (Retry, Manage host) in
  place of the session (`SessionUnavailable`).
- **Prompt jump.** ⌥⌘G (`session.prompt-jump`, registered with `registerAction` while a session is shown) opens the
  timeline's "Jump to earlier prompt" picker. It applies only while the chat pane has the folder's focus
  (`usePaneFocus().focused()`). The timeline gates its own ⌘F and Find keys on `interactive()`.
- **Archived routes** (`SessionScreen.tsx`, `archive-exit-pending.tsx`):
  - `route.archived` is History's read-only open. The screen keeps the archived session (the callout in the composer's
    place) until this visit sees it go from archived to live (`useArchivedOpen`). Then it calls
    `rememberLastRoute(route)` (saved as the live session) and treats the visit like a live one.
  - A session archived while on screen (/exit, the sidebar, another client) leaves: the route is replaced by a new
    session in its project (`{ kind: "new", hostId, folder, draftId: "archive-<id>" }`), which is remembered. The folder
    is the project's canonical folder (by ID, else the worktree owner), the session's own folder for `global`, else
    none. While the destination folder is unread (the projects read, then the folder identity) the screen shows
    `ArchiveExitPending`, with an error and Retry when the read fails; a session whose folder is gone starts without
    one. A startup-restored session defers the exit until the host's fresh catalog settles (`startupPending`).
  - A plain route that opens an already archived session (a deep link, a notification) leaves the same way at once.
    History, the sidebar and the Command Center open archived sessions read-only (`archived: true`).

## Folder screen

- **Route.** `{ kind: "folder", hostId, folder }`. The shell makes a new screen per route, so the screen reads its host
  and folder once.
- **Folder read.** `readFolderIdentity` (`useFolderIdentity`) calls `host.api.folderLocation` (OpenCode's
  `location.get`: the folder as spelled, and its project) while the host is connected, again on each reconnect and on
  Retry. The screen reads it itself, not through the host store's cached folder identity, because the store's cache
  drops the read's error, and the failed state shows that error.
  - A "folder missing" answer is null (`missingFolderAsNull`).
  - A failed read keeps the last folder but forgets a null. Only a null is missing.
- **Gate.** `resolveWorkspaceRouteState` takes the host's connection (`hostConnection`, else "connecting"), its name
  (`hostLabel`) and the read: loading; missing (Back goes back, else to History); unreachable (the shell's
  `WorkspaceUnreachable`; Retry is `retryHost`, Manage host is `manageHost`); recoveryInspectionFailed (the error, Retry
  reads again, Back).
  - The gate sits under an empty `MenuHeader` on `surface0` (`renderWorkspaceScreenGateShell`), without the side panel
    column (`useSidePanelSuppressed`; the panel keeps its tabs and shows again with the folder).
  - The shell retries the route's host as the route takes focus (`retryRouteHost`).
  - "ready" and "reconnecting" (a folder that was read, while the host is away) show the folder.
- **Folder.** `folder-screen` on `surfaceFolder` holds the header and a `surface0` content area, `AgentlessChat`.
  - The title is the project's name when the folder is the project's own (`findProjectByID` over `host.projects()`,
    previous IDs too), else the route folder's name. The subtitle is the resolved folder's name, shown when it differs
    from the title (case-insensitive).
  - There's no composer: sessions start from New session.

## iPad and Android

The compact layout (`isCompact()`: a phone, an iPad in Split View, a narrow window) and iOS and Android (`isNative`)
are branches in the same components. The timeline's own branches are in [its README](../timeline/README.md).

- **Header.** Compact uses the shell's `CompactHeader`: the drawer's menu button, the title and under it the project
  row. The trailing island holds the workspace menu, New Side chat and the side panel toggle, as round 44 pt buttons
  (`header-island`). A column narrower than 500 pt (the side panel docked beside it, on an iPad or the Mac) takes the
  compact header too; on the Mac, `CompactHeader` keeps the traffic lights' room.
- **Project row.** Compact: the host's badge first (as the host's badge setting says), a "·", then the project, kept
  even when it repeats the title. Wide: the project only, when it says something else.
- **Menu.** Compact: a sheet titled "Agent actions" (`Menu`'s `sheetTitle`, compact only). Its destructive Archive shows
  while the session takes writes and isn't archived; it asks as the sidebar does when work stops or subagents go with
  it, then the archive exit leaves for a new session.
- **Floating header.** On iOS and Android compact, the header floats over the transcript behind a fade
  (`FloatingHeaderFade`: `surface-folder`, solid under the header, then dissolving over 48 pt). The transcript starts
  under it (`topOverlayInset`) and scrolls beneath it; "Loading conversation" sits below it; a fullscreen editor hides
  it. The composer's capacity keeps the room under it (`ComposerViewport`). On the Mac's compact layout the header stays
  stacked, as on the web. On native the header stays first in tree order but layers over the transcript.
- **Cards and notices.** The pending permission and question cards end the transcript (`AgentStreamView`'s
  `pendingRequests`) on every platform, at the chat column's width, and scroll with it, keeping the track pills'
  clearance (`COMPOSER_PILL_CLEARANCE`, 8) above the pills or the composer. A question's Dismiss and Submit
  / Next sit at the bottom of its card, under the options and its own field: a row wide, stacked on compact, so nothing
  is docked above the composer. The route's chat shows the folder's forms too; a side panel's chat doesn't,
  and on compact says "Close the side panel to answer folder input in the main conversation." The notices sit in the
  composer's dock slot, the track pills' clearance above the input; they give up their height before the input does
  (`DOCK_SHRINK_WEIGHT`), so the input keeps its size.
- **Completions over the transcript.** The composer's input column stacks over its pill rail (`Composer.tsx`, `z-20`),
  so the list rising out of the input covers the pills and the transcript. The dock stacks over the header, so the list
  covers a floating header too. Its height stops at the room above the input, measured at rest less the keyboard's lift
  (src/ui's `anchorRoom`; see the [composer README](../composer/README.md)).
- **Lightbox.** Share is the timeline's; the zoom is src/ui's `ZoomableImage` (NSH's Scroll zoom).

## Testing

Run the screenshot tests with the Playwright Chromium (`--browser`, see the [timeline README](../timeline/README.md));
the installed Chrome drops its page at a random test. `dev/mobile.screens.test.tsx` runs on the iPad simulator and the Android emulator through
`scripts/device-test.sh ios|android`.
