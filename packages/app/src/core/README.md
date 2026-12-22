# src/core — data layer

Everything the UI needs to talk to Hoorse daemons, with **no UI components**. Import from the barrel
`src/core/index.ts` (fixtures from `src/core/fixtures`). Behaviour (grouping, statuses, unread/attention,
ordering, titles, relative times, timeline rows) is covered by the test cases in the tests here.

## Quick start

```tsx
import { createCore, CoreContext, useCore, sessionTitle } from "./src/core";
// import { createFixtureCore } from "./src/core/fixtures";   // synthetic data, no daemon

// App shell: one Core for the app's lifetime.
const core = createCore();                       // local daemon auto-detected + saved remote hosts
mount(() => (
  <CoreContext.Provider value={core}>
    <Window id="main">…</Window>
  </CoreContext.Provider>
));

// A feature component (read the context in the body, never in a handler):
function SessionTitle(props: { hostId: string; sessionID: string }) {
  const core = useCore();
  return <Text>{sessionTitle(core.host(props.hostId)?.session(props.sessionID))}</Text>;
}
```

Every store read is an **accessor** (a signal read): call it inside JSX bindings, `computed` or
`effect` and it tracks. Values are immutable snapshots (a new object when something changed, the same
object otherwise), so `<Each of={…} key={…}>` keeps unchanged rows, and timeline rows are memoized
per message and, in a running turn (one message that is new for every event), per part: a call an event did
not touch stays the same item, so an open group's rows do nothing for it. Stores live outside component
owners: they use plain listeners, never effects, so nothing leaks. The only thing that must be created in a
component body is `createSidebarModel`.

## Module map

| Path | What |
|---|---|
| `index.ts` | Barrel: everything below except fixtures |
| `core.ts` | `createCore(options)`, `coreFromStores()`, `Core`, `CoreContext`, `useCore()` |
| `types.ts` | V2 wire types, aliases of `@opencode/client`'s where they agree (`SessionStatus`, `InboxItem`, `PermissionRequest`, `FormField`/`FormAnswer`, `Project`, `Agent`, `CatalogModel`, `Provider`, `TokenUsage`, `ModelRef`, `CommandInfo`, `SkillInfo`, `FsEntry`, `InboxDelivery`, …). The client's type with one key loosened, each with its reason in the file: `SessionInfo` (`metadata`), `ToolState` and so `AssistantTool`, `AssistantContent`, `AssistantMessage`, `MessageInfo` (`content`), `FormInfo` (`fields`, `location`), `SkillAttachment` (`name`), `ToolFileContent` (`name`). The app's own: `PromptFile`, `SessionUpdate`, `CatalogProject`, `OpenCodeEvent`, `ServerInfo` (the daemon's hello) |
| `ids.ts` | `createMessageID(now?)` (`msg_` + 12 hex + 14 base62, OpenCode `Identifier.ascending`), `createClientId()` (`cid_<uuid>`) |
| `time.ts` | `describeTimeAgo`, `describeCompactTimeAgo`, `formatMessageTimestamp`, `formatResetAt`, `formatTimeOfDay`, `formatDuration`, `nowMinute()` (tracked clock, ticks once a minute) |
| `intl.ts` | `installIntlFallbacks()` (runs on import), `FallbackSegmenter`: the `Intl.Segmenter` NSH lacks (see Notes) |
| `notifications.ts` | The guarded `protocol/session-notification.ts`: `readSessionAttention`, `buildSessionNotification`, `buildSessionPushNotification`, `sessionAssistantPreview`, `SessionAttention` |
| `collate.ts` | `compareText(a, b, { numeric?, sensitivity? })`: ICU-like ordering (see Notes) |
| `version.ts` | `MIN_DAEMON_VERSION`: the oldest daemon release this app accepts (older ones get the daemon-outdated callout) (re-exported by `src/app/app-info.ts`); the hello's `APP_VERSION` (`hosts/connection.ts`) falls back to it |
| `transport.ts` | `HostTransport` (what stores talk to), `daemonTransport(client)`, call/event/file types, `EventsTunnelState` (the daemon tunnel's event-stream state) |
| `api.ts` | `OpenCodeApi` (typed native routes + oc-plugin's `opencode-improved` RPCs), `ApiError`, `UnsupportedPluginMethodError`, `isNotFound`, `isConnectionEnded`, `errorMessage`, `isFolderMissingError`, `FOLDER_MISSING_MESSAGE` |
| `events.ts` | `EventHub`: one resumable event subscription per host, demand leases, fan-out |
| `hosts/discovery.ts` | `discoverLocalDaemon()`, `readLocalCredential()`, `hoorseHome()`, `parseListen()`, `localDaemonServerId()` (tracked pid-file serverId), `refreshLocalDaemonServerId()` |
| `hosts/registry.ts` | `HostRegistry`: local host + saved remotes (probe/upsert by serverId, remove incl. local; `HostIdentityClaimRefusedError`) (Storage `core.hosts.v1`), per-host clientIds (`core.clientIds.v1`), per-host color/badge/local name on this device (`core.hostAppearance.v1`) |
| `hosts/probe.ts` | Add host's probe: `probeHost`, `HostProbeError`, `HostProber`, `ProbeClient`, `describeAuthFailure`, `pickProbeReason` (the app's `test-daemon-connection.ts`) |
| `hosts/appearance.ts` | `HostAppearance`, `HostColor`, `HostBadgeDisplay`, `HOST_COLORS`, `HOST_BADGE_DISPLAYS`, `HOST_COLOR_LABELS`, `HOST_BADGE_DISPLAY_LABELS`, `defaultHostAppearance`, `parseHostAppearance`, `resolveHostBadgeDisplay`, `selectHostBadges`, `HostBadgeModel` (the app's `hosts/appearance.ts`) |
| `hosts/connection.ts` | `HostLink` (interface), `HostConnection` (one DaemonClient per host over its routes: `activeRoute()`, `activeRouteIndex()`, `routeKeyFaults()`, `addBackupRoute`, `setVisible`, `appOpened`, `resume`, `retryOffline`, `onServerInfo`), `toServerInfo` (normalizes `server_info`, including `deleteMovesToTrash`), `HostConnectionOptions` (`connectingWindowMs`), `ConnectionStatus` |
| `hosts/routes.ts` | Backup addresses: the route model (`entryRoutes`, `planHostRoutes`, `routedClientOptions`, `LAN_ROUTE_STAGGER_MS`), encrypted/LAN routes (`createEncryptedRoute`, `isEncryptedRoute`, `isLanConnection`), the Addresses rows (`formatRouteAddress`, `formatRouteKind`, `withBackupRoute`, `withoutBackupRoute`, `withRouteMovedUp`, `moveRouteUpIssue`), adding one (`parseBackupAddress`, `backupAddressIssue`, `backupTokenIssue`, `backupRouteFor`, `BackupRouteError`, `BackupRouteMismatchError`, `describeBackupRouteFailure`), key changes (`RouteKeyFault`, `noteRouteAttempt`, `confirmRouteKeys`) |
| `hosts/client-info.ts` | The hello's `clientInfo` (the Mac: `platform: "desktop"`, its name, macOS version; iOS: "iPad"/"iPhone", `ios`, the OS version; Android: `android`, the release): `clientInfoOf`, `helloClientInfo`, `platformLabel`, `setMachineNameReader` |
| `hosts/text-frames.ts` | `textFrameReaders()`: a connection's compressed text frame reader, inflated one frame at a time by `hoorse-crypto` (`useNativeTextFrames`; no `DecompressionStream`), or undefined without the module |
| `hosts/app-state.ts` | Lifecycle and network reconnects: `watchAppState(core)`, `appStateActions`, `applyAppStateActions`, `readAppState`, `AppState`, `AppStateAction`, `AppStateTarget` |
| `hosts/e2ee.ts` | The encrypted routes' crypto (re-exports `native/e2ee-primitives.ts`): `useNativeE2eeCrypto`, `e2eePrimitivesOrError`, `e2eeUnavailableIssue`, `E2eeUnavailableError` |
| `hosts/websocket.ts` | The phones' route sockets: `appRoutePlatform(native?)`, `nativeWebSocketFactory`, `nativeWebSocket` (a WebSocket over NSH's `websocket.connect`: every route on iOS, Android and macOS, with its route headers, a bounded send buffer and an event when a write finished) |
| `hosts/offline-backoff.ts` | `getAppClientReconnect(desktop?)`, `CONNECTING_AFTER_FOREGROUND_MS` |
| `hosts/reduced-data.ts` | `reducedData()`: Low Data Mode / Data Saver on a phone (`network().constrained`) |
| `model/reducer.ts` | `applySessionEvent(state, event, sessionID)` (pure, immutable, structural sharing), `admitInboxItem`, `replaceLatest`, `prependOlder`, `hasOpenTools`, `eventSessionID`, `INFO_EVENTS`/`REREAD_EVENTS` (which events patch in place / re-read), `patchExternalSelection` |
| `model/rows.ts` | `projectChatRows(messages, cache?)`, `createChatStream(sessionID, forkedAt?)`, `executionTurns`, `composerTracks`, `ChatRow` |
| `model/chat-types.ts` | `StreamItem`, `ToolCallDetail`, `AgentMessage`, `TodoEntry`… (the app's `types/stream.ts`) |
| `model/tool-detail.ts` | `openCodeToolDetail(tool)` → `ToolCallDetail`, `openCodePermissionToolDetail`, tool media helpers |
| `model/host-availability.ts` | `hostAvailability`, `HOST_AVAILABILITY_MESSAGES`, `hostRetryAction`, `isOpenCodeUnavailable(OrStarting)`, `resolveDaemonOutdatedCallout` (the app's `sidebar/availability.ts` and `resolve-daemon-outdated-callout.ts`) |
| `model/status.ts` | `sessionStatusModel`, `statusIconModel`, `sessionActivity`, settled activity (`settleActivities`, `subtreesWorking`, `withDescendants`, `dockBadgeCount`, `SettlingActivity`), `sessionIsUnread`, `nodeOwnBucket`, `nodeOwnQuietness`, `canMarkSessionDone`, `questionInput`, `isParentQuestion`, `rollupSessionStatus`, `mostUrgentSessionStatus`, `sessionIsDone`, `QuestionAudience`, `SessionUsageLimit`, `STATUS_GROUP_ORDER`, `STATUS_LABELS` |
| `model/tree.ts` | `projectSessionTree(hosts, {archived?, keepSideChats?})`, `createSessionTreeProjection` (shares unchanged nodes), `archivedSessions`, `listedSessions`, `filterSessionTreeByHost`, `projectSidebarRows` (root sessions only), `createRowNodes`, `sameElements`, `sidebarRowSource`, `nodeNested`, `folderIdentityKey`, `folderIdentityRequests`, `resolvedFolderNodes`, `filterMissingFolderNodes`, `SessionNode` |
| `model/projects.ts` | `groupProjectSessions`, `projectOptions`, `projectName`, `folderName`, `sessionTitle`, `chooseProject`, `projectIconDataUri`, `projectIconDataUriFor`, project colour (`projectColorName`, `projectColorKey`, `projectIdentityKey`, `stampProjectColor`, `resolveProjectPresentations`, `resolveHostProjectPresentations`, `projectPresentationFor`, `resolveProjectColors`, `resolveHostProjectColors`, `ProjectPresentation`), sidebar keys/order helpers, `compareSessions`, `compareProjects` |
| `model/forms.ts` | Question/form drafts: `formFields`, `initialFormDraft`, `evaluateForm`, `setFormValue`, `toggleFormOption`, `setFormText` |
| `model/catalog.ts` | `selectableModels`, `groupModels`, `visibleAgents`, `resolveAvailableModel`, `modelKey` |
| `model/prompt-files.ts` | Attachments: `preparePromptFile(s)`, `directoryPromptFile`, `fileUri`, `assertPromptFileSize`, `assertPromptSize`, `folderFileLabel`, `selectFolderFileBytes`, `mimeTypeForPath`, `FileReadLimitError`, the limits (`PROMPT_FILES_MAX_BYTES`…), `PromptFileSource`, `PreparedPromptFile`, `FolderFileSelection` (the app's `attachments/prompt-file.ts`) |
| `model/fork.ts` | Forking: `forkBefore`, `FORK_REPLY_UNAVAILABLE`, `buildForkTranscript`, `transcriptEntries`, `transcriptPromptFile`, `TranscriptToolDescriber`, `ForkTranscriptError`, `MAX_TRANSCRIPT_BYTES`, `createMessagePageReader` (with the message index), `isTooLargeError`, `isMessagePlaceholder`, `MessagePageRequest` (`type`) (the app's `session/fork-boundary.ts`, `session/fork-transcript.ts`, `opencode/message-pages.ts`) |
| `model/message-index.ts` | `sessions.message_index`: `MessageIndexOutput`, `messageIndexOutput`, `recoverMessageContent`, `messagePlaceholder`, `OVERSIZE_MESSAGE_TEXT`, `SnapshotChangedError`, `MESSAGE_CONTENT_LIMIT`, `MESSAGE_CHUNK_LIMIT` (the app's `opencode/message-index.ts`, `message-content.ts`) |
| `model/history-placeholders.ts` | `createNativeHistoryStream(sessionID, forkedAt?, sideChatCreatedAt?)`: the chat stream with placeholder notices and a Side chat's cut (the app's `agent-stream/history-placeholders.ts`) |
| `model/side-chat.ts` | `readSideChats`, `SideChatsState`, `SideChatTabs`, `SIDE_CHAT_TITLE`, `SideChatArchived` (the app's `side-chat/source.ts`) |
| `model/background-command.ts` | `blockingCommand`, `backgroundCommandWait`, `BlockingCommand`, `BACKGROUND_COMMAND_DELAY_MS` (the app's `tool-calls/background-command/model.ts`) |
| `model/rewind.ts` | Rewinding: `RewindIncompleteError`, `REWIND_INCOMPLETE`, `rewindConfirmation`, `latestRewindTarget`, `canOfferLatestRewind`, `sessionIsRunning`, `hasStagedRevert`, `STAGED_REVERT_NOTICE`, `LATEST_TURN_CHANGED` (the app's `session/rewind.ts`, `components/rewind-menu.tsx`, `command-center/rewind-registration.tsx`) |
| `model/git.ts` | Native VCS: `VcsInfo`, `parseVcsInfo`, `VcsDiffMode`, `GitResponseError` |
| `model/add-project.ts` | Add project rules: `buildAddProjectMethods` (no Clone), `filterAddProjectHosts`, `folderSearch`, `buildWorkingDirectorySuggestions`, `buildProjectPickerOptions`, `typedFolderPath` (a typed `/repo/app/` opens `/repo/app`), `expandHomePath` / `homeFromTildeSearch` (a typed `~/x` expands against the host's home, read off a `~` search), `isOpenableProjectPath`, `shortenPath`, `describeDirectory`, `joinDirectoryPath`, `directoryNameError`, `isAbsoluteFolder` |
| `stores/host-store.ts` | `HostStore`: everything for one host; `RunningJob`, `FOLDER_HOLD_MS`, `addProjectHosts` |
| `stores/devices.ts` | Settings → Host → Devices: `DevicesApi`, `createDevicesApi`, `devicesListable`, `DevicesListable` (`HostStore.devices`) |
| `model/connected-clients.ts` | The Devices list's rows and wording (the app's `devices/connected-clients.ts`, as is) |
| `model/sync-status.ts` | The chat's sync toast: `resolveTimelineSyncState`, `TimelineSyncState`, `SyncCause`, `TIMELINE_SYNC_LABELS`, `UPDATING_TOAST_DELAY_MS`, `QUIET_TOAST_CEILING_MS` (read it as `SessionTimeline.syncState()`) |
| `stores/session-timeline.ts` | `SessionTimeline`: one open session's messages, rows, paging, live events |
| `cache/tail-store.ts` | The chat cache's kept pages: `createTailStore`, `sweepTails`, `CachedSession`, `TailStorage`, `TAIL_*`, `CACHE_MESSAGES`, `CACHE_SAVE_INTERVAL_MS` (Chat cache) |
| `cache/kept-store.ts` | The small values of a host kept beside the pages: `createKeptStore`, `sweepKept`, `KEPT_*`; `HostStore.keep` / `kept` / `setPerson`; `ExtResource`'s `kept` argument (Chat cache) |
| `cache/tail-storage.ts` | Where they live: `deviceTailStorage` (one file per entry under the data folder, NSH Storage on the web and on phones without one), `fileTails` (files with NSH Storage as the fallback), `storageTailStorage`, `memoryTailStorage`, `PHONE_TAIL_CHARS` |
| `cache/preload.ts` | The phone preload: `createRootPreload`, `PreloadHost`, `PreloadEnvironment`, `PRELOAD_*` |
| `cache/interaction.ts` | `noteInteraction` (the app shell's touches and scrolls), `lastInteraction`, `onInteraction` |
| `stores/catalog-store.ts` | `FolderCatalog`: agents / models / providers / default model of a folder |
| `stores/services.ts` | `FilesApi` (+ `FileTreeChange`, `FileWatch`, `FileDownload`, `FoundEntry`, `FindOptions`), `escapeExplorerPath`, `parentExplorerPath`, `bytesToBase64`, `GitApi` (+ `GitDiffOptions`, `FolderDiffStat`, `GitEventSource`, `waitForVcsActivation`) |
| `stores/background-jobs.ts` | `SessionBackgroundJobs`, `JobInfo`, `JobState`, `applyJobUpdate`, `jobUpdate`, `ShellDetails`, `readShellDetails`, live output (`readLiveShellOutput`, `readShellOutputPage`, `LiveShellOutput`, `ShellOutputPage`, `LIVE_SHELL_OUTPUT_WINDOW`, `LIVE_SHELL_OUTPUT_POLL_MS`) (the app's `background-work/jobs.ts`, `host.ts`, `tool-calls/live-shell-output.ts`) |
| `stores/session-todos.ts` | `SessionTodos`, `readSessionTodos`, `todoScanSlot`, `TODO_SCANS_KEY`, `todoScanWrites` (the app's `composer/task-list/native-todos.ts`) |
| `stores/sidebar.ts` | `SidebarPrefs` (memory only), `createSidebarModel(core)`, and the pure `buildSidebarProjects`, `buildSidebarFolders`, `sessionTree`, `rollupBuckets`, `buildStatusGroups`, `SidebarFolders`, `nodeQuietness`, `canMarkNodeDone`, `hostBadges` |
| `stores/usage.ts` | **Not in the barrel.** The sidebar footer's Usage row: `sidebarUsageAverages`, `hostClaudePool` (composes `ext/usage`, see Usage) |
| `fixtures/` | `createFixtureCore()`, `FakeTransport`, `FakeLink`, synthetic data, `fixtureIds` |
| `fixtures/fake-git.ts` | `FakeGit` (the fixture host's repositories and native VCS routes), `FakeRepo`, `FakeVcsFile`, `defaultFakeRepo`, `fakeVcsFile`, `FakeGitError` |
| `native/` | The app's nshms in core (`native/README.md`): `loadNativeModules()` (App.tsx), the encrypted routes' crypto (`e2ee-primitives.ts`, re-exported by `hosts/e2ee.ts`), the secure store (`secure-token-store.ts`: `secureStoreFor`, `secureTokenStore`, `storageTokenStore`, `HOST_PASSWORDS_ITEM`, `ROUTE_HEADERS_ITEM`) |
| `smoke/` | Throwaway entries for the smoke tests (`CoreSmoke.tsx` live, `AppStateProbe.tsx` headless) |

## Wire validation and usage-limit rows

DaemonClient validates
parsed JSON frames with ArkType validators precompiled for QuickJS. Native event data and native
JSON bodies pass through to core intact. The pairing code commits to its secret
(`pairingCommitment(secret, key)`). The chat cache is in
"Chat cache". `CcProxy*Schema.parse` became `.assert` (ArkType's throwing call). A chat shows one
Claude usage-limit warning per outage (`projectChatRows`, rows.ts `appendQuotaWarning`): a warning or
subagent report before the previous one's reset is the same outage, the conversation's own warning
replaces a subagent's, and a message you send starts a new one; `ChatRow.poolRetryAt` carries the reset.
`sessionUsageLimit` takes a refusal's named reset time (`poolUsageLimitRetryAt`: another Mac's pool says
`until <time>`) before its countdown.

## Host and session APIs

What the features read from core:

- **Backup addresses.** `HostEntry` keeps `url` (the first address) and gains `backups`,
  `e2eePublicKey` and `routeHeaders`. Read the rows with `registry.hostRoutes(entry)`; add one with
  `link.addBackupRoute({ address, headers }, { probe })`; remove or reorder with
  `registry.removeBackupRoute` / `moveRouteUp`; show the carrying route with `link.activeRouteIndex()`
  / `activeRoute()` and key changes with `link.routeKeyFaults()`. Format with `hosts/routes.ts`.
  NSH's global WebSocket can't send headers. On iOS and Android, routes that need them (a Cloudflare
  Access token) go through the `websocket` module (`hosts/websocket.ts`) on every native host, the Mac
  too; the web leaves them out, as a browser can't send them.
- **Devices.** `host.devices` (live connected clients); rows from `model/connected-clients.ts`.
- **The +N −M pill.** `host.git.diffStat` / `folderDiffStat` (`vcs.diff`), `activatedInfo`.
- **The folder's branch.** `host.git.info(directory, signal?)` is OpenCode's native `vcs.get`, typed
  (`VcsInfo`: `provider`, `branch.current` / `default`): "Copy branch name" (`useVcsInfo`).
- **The sync toast.** `timeline.syncState(active)` (`model/sync-status.ts`) gives "Loading conversation",
  "Reconnecting" and "Updating messages" (`catching_up`), each of which can be `quiet`;
  `timeline.syncCause()` is why. `host.createdSession(id)` / `rememberCreated(session)` keep a chat this
  client made quiet, and a stream lost while the app is hidden (`host.appVisible()`) comes back as a quiet
  "resume". Core reads one chat at a time, so `syncVerified` is the finished read itself.
- **A read the connection ended** (read-source.ts `followConnection`) is no failure: `timeline.state()` stays
  "loading" (a later read keeps what the chat shows) and the chat reads again once the host is back.
- **Reasoning mid-stream.** OpenCode reads an open reasoning part as "": the chat shows the reasoning
  deltas it received, from before the page landed too, and the whole part when it ends; a read it starts
  again keeps the text it holds (inflight-text.ts).
- **New connections.** `host.connectionEpoch()` counts each time the host comes online
  (`useHostRuntimeConnectionEpoch`): Files reads its tree again on a new one.
- **Waiting and the dock badge.** `host.sessionRunningJobs(id)` (every job kind),
  `host.settledActivities(sessions?)`, `host.subtreeWorking(id)`, `withDescendants`,
  `dockBadgeCount`: a session counts once its subagents and jobs have reported back.
- **Question audience.** `host.questionAudience(id)` is native ancestry (`parentID`), no read.
- **Live command output.** `host.readLiveShellOutput(sessionID, shellID, previous?)` every
  `LIVE_SHELL_OUTPUT_POLL_MS` while the output shows.
- **New session.** `host.createSession({ …, title, permissions, modelVerifiedAt })`. It names the session
  itself: a create that got no answer keeps the ID, and the same folder, title, Agent, model and permissions
  send it again, which OpenCode answers with the session it already made. A changed value, or a lost session
  that has been used since, gets a new ID.
- **Visibility and reconnects.** Call `watchAppState(core)` once in the app's root component; see
  "Phone connectivity". `HostConnection.setVisible(visible)` pauses route checks and suspend detection.
- **Not in core:** terminals (`TerminalsApi`, `attachTerminal`), file writes
  (`FilesApi.write`, `create`, `rename`, `duplicate`), worktree reads (`projectWorktrees`),
  review-base, Clone, `readShellOutput` (whole tail),
  `problem-log/` and the client-log listing (`clients`, `describeClientLabel`, the client filter),
  the automation form, `create` and cron validation, the plugin's `accounts.list` (`Accounts`),
  the `closeTerminals` restart option, Clone (`cloneRepository`, `projects.clone`, the clone helpers,
  `model/git-remote.ts`) and Remote SSH (`HostEntry.ssh`, `remoteSsh`: a saved SSH row is kept hidden
  and written back unchanged).

## Phone connectivity

What the iPad and Android apps need from core to reach a host, from `runtime/`:

- **App state.** `watchAppState(core)` (call it in the root component's body) feeds `lifecycle()`,
  `network()` and `wakeCount()` to `core.setAppState(state)`. `appStateActions` decides:
  - the first state, in front: `appOpened()` (the connecting window);
  - hidden (not `active`): `setVisible(false)` on every host;
  - back in front on a phone: `resume("foreground")` (connected sockets checked, offline ones dial
    now, backoff started over); on the desktop: `retryOffline("foreground")`;
  - a wake from sleep: `resume("system_resume")`;
  - a network that comes back or moves: `retryOffline("network_change", { verifyConnected: true })`
    (a hidden phone waits for the foreground).
  A host waiting on the user (a refused password, another daemon) is left alone.
- **Connecting window.** For `CONNECTING_AFTER_FOREGROUND_MS` (25 s) after the app opens (its first
  app state, the `opened` action) or a phone app comes back (`resume("foreground")`), a remote host
  that hasn't answered reads `connecting`, not `offline` (`createCore({ connectingWindowMs })`; 0
  turns it off). Local hosts aren't affected. The window follows app state: a Core that never gets
  `setAppState` (fixtures, dev entries, feature tests) keeps plain statuses; a test opts in with
  `core.setAppState(...)` or `link.appOpened()`.
- **Retry pacing.** Each client widens its retries after two minutes away
  (`getAppClientReconnect`: up to a minute on the desktop, five on a phone), and a remote's first
  retry after a foreground comes quickly (`quickForegroundRetry`).
- **Encrypted routes.** One crypto for every encrypted route (backups and encrypted primaries): the
  `hoorse-crypto` nshm, once the app hands it over with
  `useNativeE2eeCrypto(HoorseCrypto)` and it passes the known answers. There is no fallback: without
  it (the web) or when it fails, encrypted routes can't run (`E2eeUnavailableError`: "This app has no
  device encryption module…" or "This device's encryption failed its self-check…",
  `runtime/e2ee-unavailable.ts`). The implementation is `native/e2ee-primitives.ts`;
  `hosts/e2ee.ts` re-exports it for core, and `planHostRoutes` takes `e2eePrimitivesOrError()` unless
  a route platform brings its own. On the error it leaves the encrypted routes out and keeps the reason
  (`plan.unavailable`): the host's unencrypted routes still dial; a host with only encrypted ones
  can't plan (`routedClientOptions` throws it), so `connect()` sets status `error` with the reason
  as `error()`, with no client to retry; Settings shows `e2eeUnavailableIssue()` beside each encrypted
  address.
- **Native sockets.** `appRoutePlatform()` on iOS, Android and macOS dials every route (and a host with
  one address, `connection.ts`) through `websocket.connect(url, { headers })` (`nativeWebSocket`), writes
  one at a time, and keeps a route with headers in the plan (`canSendHeaders`). Sends wait in a buffer of
  at most 8 MiB and 1,024 messages (`send` throws `ERR_NSH_QUOTA_EXCEEDED` past it, as the global
  WebSocket's does), and `onBufferedAmountChange` wakes a send waiting for the buffer to drain, where the
  transport polls the web's WebSocket every 10 ms; the 20-second stall and 5-second suspend rules are the
  same. The web, and a route that asks for subprotocols, use the global WebSocket. A full buffer drops only what
  the app can lose (`client_heartbeat`, `register_push_token`: the client's `sendSessionMessage`, which
  `suppressSendErrors` keeps quiet); a call rejects with the refusal, and so does a file upload whose frame
  is refused (`sendBinaryFrame`; `hosts/websocket-backpressure.test.ts`).
- **Device label.** The hello names an iPad "iPad", an iPhone "iPhone"; an Android device names
  none (NSH reports no maker or model) and gives its release.
- **Data saver.** `reducedData()` (tracked) is true on a phone in Low Data Mode or Data Saver
  (`network().constrained`). The phone preload reads nothing then (Chat cache).
- **Secure store.** `createCore({ secureStore })` takes the `hoorse-secure-store` nshm where
  `secureStoreFor` allows it (`loadNativeModules()`, in App.tsx). Core has one secure store
  (`native/secure-token-store.ts`, see `native/README.md`): the Keychain on iOS and macOS, an AndroidKeyStore key on
  Android, readable after the first unlock, on this device only. Every item is under the service
  `hoorse`, and each secret map is one item:
  - **Host passwords** (`HOST_PASSWORDS_ITEM`, `host-passwords.v1`) and **route headers**
    (`ROUTE_HEADERS_ITEM`, `route-headers.v1`: a Cloudflare Access token, each host's
    `RouteHeaders` as JSON), by host id. The rules are the same for both:
    - the rows in `core.hosts.v1` carry neither once the store holds it;
    - what an older build saved on a row moves on the first read;
    - without a module each keeps its own Storage key (`core.hostPasswords.v1`,
      `core.routeHeaders.v1`);
    - a store that can't be read this launch is never written, and the secret stays on the rows
      until a later launch reads it;
    - a failed write fails the save (Add host, Addresses), so Storage never gets the secret.

  A build the Keychain refuses for a missing entitlement (-34018: NSH's iOS development hosts) keeps
  both in Storage, saying so once. Headless tests never reach the login keychain: `secureStoreFor`
  drops the Mac's build when the runner plays a phone, and the module gives a run that plays macOS
  its in-memory fake.

## Core

```ts
interface Core {
  registry: HostRegistry;
  hosts(): HostStore[];                          // tracked; local first, then saved remotes
  host(id: string): HostStore | undefined;       // the local daemon is "local"
  sidebar: SidebarPrefs;
  readonly fixture: boolean;
  setAppState(state: AppState): void;            // lifecycle/network/wakes → every host (watchAppState feeds it)
  dispose(): void;
}
function createCore(options?: {
  autoConnect?: boolean; includeLocal?: boolean; persist?: boolean;
  secureStore?: SecureStoreModule | null;        // the hoorse-secure-store nshm (loadNativeModules)
  connectingWindowMs?: number;                   // default 25 s, opened by setAppState (launch, phone foreground); 0: off
}): Core;
function coreFromStores(input: { stores: HostStore[]; registry?; sidebar?; fixture? }): Core;
const CoreContext: Context<Core | null>;
function useCore(): Core;                        // throws without a provider
```

## Hosts and connections

```ts
interface HostEntry {
  id: string; kind: "local" | "remote"; label: string; url: string; password?: string;
  appearance?: HostAppearance;                   // color + badge on this device (local included)
  serverId?: string;                             // the daemon's id: a host's identity
  hostname?: string;                             // the local host's pid-file hostname until it connects (in memory)
  createdAt?: string;                            // ISO, set when saved; local = LOCAL_HOST_CREATED_AT (the epoch)
}
class HostRegistry {
  ready: Promise<void>;                          // saved hosts loaded
  entries(): HostEntry[];                        // tracked; local first (unless removed)
  entriesByAge(): HostEntry[];                   // tracked; oldest first (useHostsByAge): the first is the default
  entry(id): HostEntry | undefined;
  addRemote({ label?, url, password? }): Promise<HostEntry>;   // url: host:port, ws(s)://…, http(s)://…
  updateRemote(id, patch): Promise<void>; removeRemote(id): Promise<void>;   // remove forgets its appearance too
  appearance(id): HostAppearance;               // { color, badgeDisplay } (defaults: "none", null)
  setHostColor(id, color); setHostBadgeDisplay(id, display | null); setAppearance(id, patch);
  renameHost(id, label): Promise<void>;          // local: a name on this device (blank → the daemon's hostname); remote: its saved label
  // Add host / Remove host (see below)
  probeAndUpsert({ url, password?, label?, timeoutMs?, signal? }, { probe?, moveSavedHost = true }?)
    : Promise<{ entry, serverId, hostname, isNewHost }>;
  upsertHost({ serverId, url, password?, label?, hostname? }, { moveSavedHost?, localServerId? }?)
    : Promise<{ entry, isNewHost }>;
  removeHost(id): Promise<void>;                 // any host, the local one too
  localRemoved(): boolean; restoreLocal(): Promise<void>;
  recordServerId(id, serverId);                  // connections call it on hello
  clientId(hostId): Promise<string>;
  onChange(listener): () => void;
  onConnectionChange(listener: (id, before: HostEntry) => void): () => void;
}
hostsByAge(core): HostStore[];                   // tracked; core.hosts() oldest first (sidebar-host.tsx useSidebarHost's default)
sortHostsByAge(items, (item) => entry); hostCreatedAt(entry);   // ties keep their order; no time sorts last
activeConnection(entry, route?): ActiveConnection; // { type: "directTcp", endpoint, display }: the local host's dialled address (127.0.0.1:3737), else the route's
function probeHost({ url, password?, timeoutMs?, signal?, retryAfterDenial? }): Promise<{ serverId, hostname, version }>;
//   rejects with HostProbeError { message, reason, lastError, authFailureReason, incompatibleProtocol, helloDelayed }
class HostIdentityClaimRefusedError;            // "This address reports the server id of <label>."
type ConnectionStatus = "idle" | "connecting" | "online" | "offline" | "error";
interface HostLink {                             // HostConnection (live) and FakeLink (fixtures)
  transport: HostTransport;
  status(): ConnectionStatus; error(): string | null; serverInfo(): ServerInfo | null;
  onStatus(listener): () => void;
  connect(): Promise<void>; retry(): void; close(): Promise<void>;
  localServerId?(): string | null;               // this machine's daemon serverId (for isLocal)
  authFailure?(): "password_required" | "incorrect_password" | null;   // the refused password's reason
}
// HostConnection adds serverId(), daemonClient() and reconnect(); its localServerId is localDaemonServerId.
```

- **Appearance** (`docs/connected-hosts.md`: stored on this device). Storage `core.hostAppearance.v1`,
  `{ [hostId]: { color, badgeDisplay, label? } }` (`label` only for the local host). Entries carry it as `entry.appearance`, and the local entry's `label` is its name on this device.
  This is the one implementation for the sidebar's badges and the host pages.
 - **Keys.** Core keys appearance by entry id. An upsert keeps a host's id when it moves, so its label and appearance stay with it.
  - **Badges.** `selectHostBadges(...)`, or `hostBadges(hosts, enabled)` from `stores/sidebar.ts`. The
    local host hides its badge until the user chooses; a remote shows its name.
- **Local host**: endpoint from `$HOORSE_HOME/hoorse.pid` (`listen`, `serverId`; its `hostname` names the host until it connects) → `config.json`
  `daemon.listen` → `127.0.0.1:3737` (`HOORSE_HOME` defaults to `~/.hoorse`). The credential
  (`local-credential`) is re-read on every connect attempt, since it rotates when the daemon restarts.
- **serverId binding.** The local DaemonClient's `expectServerId` is the pid file's `serverId`, which
  also goes on the local entry. A remote binds to its saved `serverId` (probed, or recorded from its
  first `server_info`), so a different daemon at the address reads as a mismatch error.
- `clientType: "mobile"`, as the Hoorse app sends it (`packages/app/src/runtime/host-runtime.ts:366`).
  The daemon does not branch on it. `clientId` is `cid_<uuid>`, persisted per host.
- Timeouts are 4 s for connect and 4 s for hello. Reconnect is DaemonClient's own backoff. When the
  client is replaced, the facade transport moves its event subscriptions to the new client.
- **A moved host reconnects.** Core rebuilds a host's client when its address, password or serverId
  changes (`onConnectionChange` → `HostConnection.reconnect()`), from `upsertHost` or `updateRemote`.
- **Auth failures.** A refused password sets `link.authFailure()` to `"password_required"` or
  `"incorrect_password"`. The host reads `error`, with the app's message ("Password required" /
  "Incorrect password", DaemonAuthenticationError). It clears on the next good hello or `reconnect()`.

**Add host** (host-runtime `probeAndUpsertDirectConnection`, `upsertHostInProfiles`; connected-hosts.md "One connection per host")

- **Probe.** `probeHost` connects once (4 s + 4 s + 250 ms; no reconnect), reads `serverId`,
  `hostname` and `version` from the hello, then closes. Its failures are `HostProbeError`s carrying the
  client's reasons, as the app's `DaemonConnectionTestError`:
  - a refused password reads "Password required" / "Incorrect password", with `authFailureReason`;
  - a specific `lastError` beats a generic "transport error";
  - "Connection timed out" sets `helloDelayed` when hello was pending (or on close 1013).
- **Upsert by serverId** (`probeAndUpsert` probes, then `upsertHost`):
  - **This machine's daemon.** The probed serverId is the local daemon's: the result is the local
    entry, restored if it was removed (`isNewHost: true`). Saved remotes with that serverId merge into
    it. The local host keeps connecting through discovery, whatever address was typed.
  - **A saved host.** One with that serverId, or saved at that address, moves there. It keeps its id,
    label and appearance, and every other match merges into it. A password follows only to the same
    address, unless one is entered. A label that is just the serverId takes the daemon's hostname.
  - **Otherwise** a new remote named `label`, else the hostname, else the serverId.
  - **An address the user didn't type** (`moveSavedHost: false`) can't move a saved host:
    `HostIdentityClaimRefusedError`, and nothing is saved.
- **Remove host** (`removeHost`): any host can be removed, the local one too
  (`device-hosts-page.tsx` always offers it). The local host's name, color and clientId go with it.
  The flag `localRemoved` is saved in `core.hosts.v1`, so it stays removed after a restart. Adding this
  machine's daemon again (`probeAndUpsert` with its address) or `restoreLocal()` brings it back with
  default name and appearance.
## HostStore (one per host)

```ts
class HostStore {
  id: string; entry(): HostEntry; link: HostLink; transport: HostTransport;
  api: OpenCodeApi; events: EventHub; files: FilesApi; git: GitApi;
  phase(): "disconnected" | "syncing" | "ready" | "error"; error(): string | null; connected(): boolean;
  connectionEpoch(): number;                     // tracked: one more each time the host comes online (host-runtime.ts connectionEpoch)
  appVisible(): boolean; setVisible(visible);    // the app in front (core.setAppState); a stream lost while hidden reads again as a resume
  serverId(): string | null;                     // connected daemon's id, else the last one seen
  isLocal(): boolean;                            // serverId === this machine's daemon's (use-is-local-daemon.ts)

  // Sessions: the host-wide catalog. Archived ones stay in the list, marked with time.archived;
  // the tree hides them.
  sessions(): readonly SessionInfo[];            // time.updated desc
  session(id): SessionInfo | undefined;
  sessionStatus(id): SessionStatus | undefined;  // busy | retry | idle; undefined offline/unknown
  sessionPermissions(id); sessionForms(id); globalForms(); allPermissions();
  sessionBucket(id, nested?): StatusBucket;      // own bucket, no rollup
  sessionStatusModel(id, nested?): StatusModel;  // { bucket, label, variant, icon, tone }
  sessionNeedsInput(id): boolean;
  sessionIsDone(id): boolean; doneSupported(): boolean;
  statusSources(id): StatusSources;
  questionAudience(id): boolean | "pending" | undefined;  // true: its questions go to the parent agent
  sessionUsageLimit(id): { retryAt: number | null } | null | undefined;  // pool limit of a failed run
  runningJobs(); sessionRunningJobs(id);   // "Waiting" reads any running job (shell, Code Mode, subagent, media)
  backgroundJobs(id); launchedSubagents(id); sessionTodos(id); cancelJob(jobID); readShell(id, shellID); readLiveShellOutput(id, shellID, previous?); moveToBackground(id);   // below
  openSideChat({ sessionID, key? }, parent?); sideChats(id); closeSideChat(scope, id, confirm); sideChatCreatedAt(id, scope?);   // below
  readMessagePage(request); messagePageLimit(id);   // the app's page reader and an open session's budget
  canMarkDone(id, nested?): boolean;             // the session itself; rows: SidebarModel.canMarkDone
  folderIdentity(directory): { directory, projectID } | null | undefined;  // null: folder is gone
  folderPending(directory): boolean;             // rows wait for it (≤ FOLDER_HOLD_MS = 5 s)
  canMarkRead(id, nested?): boolean;             // Ready to review or Failed (session-actions.ts)
  canMarkUnread(id, nested?): boolean;           // an idle root with no activity of its own

  // Host callouts (see below)
  availability(): HostAvailability;              // version | refused | unavailable | error | loading | connecting | disconnected | ready
  availabilityMessage(): string | null;          // the callout text, null when none
  availabilityRetry(): "events" | "refresh" | null;  retryAvailability(): Promise<void>;
  retryEvents(): boolean;                        // re-send a refused subscription, any refusal (the callout's Retry, besides a version mismatch)
  versionMismatch(): string | null;              // "OpenCode … is older than …" from the tunnel (the app's connection.versionMismatch)
  eventsState(): EventsTunnelState | null;       // the app's connection (null: not known yet)
  eventStatus(): EventsTunnelState["events"] | null;   // getTransportState()?.events: live | upstream_down | disconnected | failed {error} | idle | subscribing
  activeConnection(): ActiveConnection | null;   // while connected: the address in use (the local host's dialled host:port)
  lease({ folders?, sessions? }): DemandLease;   // useHostDemandLease: call to release; state(): active | released | error {error}
  daemonVersion(): string | null; daemonOutdated(appVersion): DaemonOutdatedCallout | null;

  // Projects / folders
  projects(): readonly CatalogProject[];         // worktrees folded, one representative per folder
  hiddenProjectIDs(); controlFolder(): string | null;   // sync, hide/unhide/open, and the refreshes keep them current
  foldersLoading(): boolean;                     // tracked: connected, and the projects or control folder haven't answered a first read (command-center.tsx)
  refreshHiddenProjects(signal?): Promise<HiddenProjectList>;   // projects.hidden.list → { projectIDs, rev }
  refreshControlFolder(signal?): Promise<string | null>;        // info.get
  projectsError(): unknown;                      // "Couldn't load projects": projects list, else control folder, else hidden list (null: all read)
  retryProjects(): Promise<void>;                // the banner's Retry: reads all three again
  archivedSessions(): SessionInfo[] | undefined; loadArchived(): Promise<void>;   // once read, sync/archive/unarchive keep it current

  // Timelines and per-folder catalogs
  openSession(id): SessionTimeline;              // shared + ref-counted: pair with timeline.release(); a running chat left stays live (Phone chat switching)
  timeline(id): SessionTimeline | undefined;     // an already-open timeline, if any
  findSession(id, signal?): Promise<SessionInfo | null>;   // a supplied ID (opencode/index.ts findSession): null for a 404 or a deletion the stream reported
  tails: TailStore | null;                       // the chat pages kept for the host (Chat cache)
  keptTail(id, updated); flushTails(); clearTails();   // read one at the catalog's time.updated; save now; delete all
  startPreload(env?); noteScreenRead();          // the phone preload; an open chat started a read
  pullRoots(); warmStored(ids); showsAtOnce(id); // a phone's sidebar opened; kept pages into memory; whether a switch shows rows at once
  heldSessions();                                // the running chats kept live without a screen, oldest first
  catalog(directory): FolderCatalog;             // cached per folder; loads on first use

  // Actions. Errors are ApiError; show .message.
  createSession({ directory, text?, agent?, model?, files?, title? }): Promise<SessionInfo>;
  sendPrompt(id, { text, files?, delivery?: "steer" | "queue", id?, skills?, agents?, resume?, metadata? }): Promise<InboxItem>; // msg_ id; retries reuse it
  generate(id, prompt, signal?): Promise<string>;   // /btw: session.generate, a reply that joins no history
  readState(): HostReadState;                    // tracked: online | connecting | offline (hostReadState(host))
  abort(id); rename(id, title);
  stopSession(id, signal?);                      // Stop: cancelPoolResume, then interrupt
  deliverSteer(id, inboxID); removePrompt(id, inboxID);  // a steer a turn ended without; remove → true if it had been sent
  replyPermission(); cancelForm();               // a bare Deny or a Dismiss also delivers the session's pending steers
  poolResume(id): PoolResumeRead;                // automatic Claude resumes: retain(); state(); rows(); refresh()
  cancelPoolResume(id, signal?): Promise<number>; refreshPoolResumes();   // read, delete, read again; app resume
  inspectArchive(id, { scope?: "local" }?): Promise<ArchiveCheck>;
  archive(id, check): Promise<void>; unarchive(id); deleteSession(id);   // archive sends scope "local" for a local check
  archiveBranch(id, confirm: (inspection) => boolean | Promise<boolean>): Promise<boolean>;   // the app's whole flow
  archivedBranch(id): Promise<SessionNode | undefined>;   // the session + its archived descendants (reads the archive)
  unarchiveBranch(id | node, onRestored?: (id) => void): Promise<void>;   // Unarchive: the session, then each child

  // Fork / rewind
  fork(id, { before?, signal? }?): Promise<SessionInfo>;   // session.fork; the fork joins the catalog
  forkReply(id, throughMessageID, { signal? }?): Promise<SessionInfo>;   // the reply's Fork (keeps its idle record)
  forkTranscript(id, throughMessageID, { describeTool?, capturedAt?, signal? }?): Promise<{ text; file }>;
  canRewind(id): boolean;                        // connected, known, not archived, not running
  rewind(id, messageID, files, { signal?, attachments? }?): Promise<{ text, files } | null>;   // stage + commit; null: nothing to do
  setAgent(id, agent); setModel(id, model);
  replyPermission(request, "once" | "always" | "reject", message?);
  replyForm(form, answer); cancelForm(form, message?);
  markRead(id);                                  // clears a manual unread mark, then POST /view if it completed since
  markUnread(id);                                // annotations.apply unread.set true
  hideProject(projectID): Promise<HiddenProjectList>;   // projects.hide
  unhideProject({ projectID, directory });       // before opening a hidden project's folder
  //   both update hiddenProjectIDs() and read controlFolder() again
  markDone(id);                                  // "Mark as done" at the current execution boundary
  // Composer (see "Composer and attachments")
  listCommands(directory, signal?): Promise<CommandInfo[]>;   // slash commands (command.list)
  listSkills(directory, signal?): Promise<SkillInfo[]>;       // skills (skill.list)
  findFiles(directory, query, { limit = 30, type?, signal? }): Promise<FsEntry[]>;  // the @-menu (fs.find)
  runCommand(id, { name, text, files?, skills?, agents?, delivery? }): Promise<void>;  // session.command
  setInboxDelivery(id, inboxID, "steer" | "queue"); sendQueuedNow(id, inboxID); cancelQueued(id, inboxID);
  setPermissions(id, rules: PermissionRule[]): Promise<void>;   // session.update {permissions}, applied at once
  uploadFile({ fileName, mimeType, bytes }): Promise<{ path, uri }>;   // daemon file.upload → file: URI
  preparePromptFiles(sources, usedBytes = 0): Promise<PreparedPromptFile[]>;  // inline or upload; limits checked first
  folderFile(directory, path, selection?): PromptFileSource;   // a folder file, whole or a line range
  attachFolderFile(directory, path, selection?, usedBytes?): Promise<PreparedPromptFile>;
  attachDirectory(directory, path): PreparedPromptFile;        // the folder's file: URI, no bytes read

  // Add project (see "Add project")
  recommendedProjectPaths(): string[];           // visible projects' folders (tracked)
  suggestDirectories(query, { limit = 30 }): Promise<string[]>;   // absolute paths, ranked by the daemon
  resolveProjectFolder(path): Promise<{ directory, projectID }>;
  createProjectDirectory(parent, name): Promise<string>;          // New directory (location.get, then transport.createDirectory)
  openProject(path): Promise<{ directory, projectID }>;           // resolve, restore if hidden
  // Notifications (see "Notifications")
  completionPreview(id, eventID?): Promise<string | undefined>;   // a completion's reply text
  sessionNotification(attention): Promise<{ title, body, data } | null>;
  sync(); handleEvent(event); queueRefresh(id);  // plumbing (tests, fixtures)
}
```

**Where status comes from (as in the app)**

- **Status.** `busy` while the session is in the host's active set (`GET /api/session/active` plus
  `session.execution.*` events). It is `retry` instead only while the session's timeline is open and
  its last assistant message carries `retry` (the app's `nativeStatus`). Otherwise it is `idle`.
- **Unread.** True when `time.idle > time.viewed`, or when the oc-plugin annotation's
  `unread.at` is at or after `time.viewed`. A nested child is never unread; its parent owns read state.
- **Needs You.** A pending permission, or a pending form. A `question` form a delegated child
  asks is routed to its parent agent instead: `sessions.question_audience` (re-read when a
  session's parent-routable questions change, forced on every sync, 3 s timeout) answers
  `{delegated}`. While delegated (or while the read is `"pending"`) the child reads **Working**.
  On an error the read fails open, so the child reads **Needs You**. Human-only questions and
  other forms always need a person.
- **Usage limited.** The session's last execution failed with a pool refusal (`poolUsageLimit` on
  the error of its last `idle` message, e.g. "cc-proxy: all accounts are spent; retry in 60
  seconds"). It is read lazily once per execution boundary, and `retryAt` is the message time plus
  the retry delay. It outranks Failed, Waiting and Done.
- **Background shells.** `GET /api/experimental/job?kind=shell&status=running` is read on sync and
  on `hoorse.background-shells.changed`. An idle session that owns a running shell reads
  **Waiting**.
- **Done.** Two cases, and only when the plugin supports Done marks:
  - an explicit mark whose stay equals `max(created, busy, idle)`;
  - 24 h without activity.
- **Rolled-up rows.** The sidebar lists root sessions only (`projectSidebarRows`). A row's bucket
  rolls up its whole subtree through `statusSource`, the full node, though its children have no rows. An idle, done or read parent with running children reads
  **Waiting**. On a disconnected host, every session reads **Unknown**.
- **Mark as done.** `HostStore.canMarkDone(id)` requires a supported, connected,
  idle, unarchived session with no activity, not done already. A row also needs a quiet subtree.
  A pinned chat is unpinned once the host accepts the mark (`HostStore.markDone`, `setPin(id, false)`);
  clearing the mark later does not re-pin it.
  `SidebarModel.canMarkDone(node)` checks that with the second rollup, quietness
  (`rollupBuckets(hosts, roots, "quietness")`). Quietness ignores the usage-limit warning and the
  nested failure mark, so shells or working children keep it from reading `idle`.
- **Mark as done without a sidebar model.** History rows and menus: `nodeQuietness(hosts, node)` and
  `canMarkNodeDone(hosts, node)` (`stores/sidebar.ts`), the app's
  `useProjectStatus([node], true, "quietness") === "idle"` plus `canMarkDone`. Neither relies on idle.
- **Folders.** Each session folder is read once with OpenCode's `location.get` (`api.folderLocation`;
  read again on sync). Rows wait for their folder's answer for at most 5 s. A folder that no longer
  exists hides its rows, unless a row still needs attention (input, a failure, unread output or
  activity); surviving children are promoted. Another spelling of a folder (symlink,
  alias) stays its own folder of the same project.

**Read state** (`sidebar/session-actions.ts`, `annotations/read-session.ts`)

- **Mark as unread** writes `annotations.apply {sessionID, ops: [{op: "unread.set", unread: true}]}`.
  The mark lives in `session.metadata["opencode-improved"].unread.at` and reads **Ready to review**.
  It is offered on an idle root with no activity (not on nested children, whose parent owns read state).
- **Mark as read** (`acknowledgeSessionRead`) first clears a manual mark (`unread.set false`), then
  views the session only when `time.idle > time.viewed`. An unknown session is simply viewed.

**Projects** (`projects/commands.ts`)

- **Remove project** in the sidebar is `projects.hide {projectID, hidden: true}`. Its rows, picker
  entry and filters go away (`hiddenProjectIDs()` is updated from the reply). Files, sessions and
  worktrees stay on the host.
- **Restore.** `unhideProject({projectID, directory})` reads `projects.hidden.list`, finds the project
  family (by id, including `previousProjectIDs`, or by its folder), un-hides each hidden id, then reads
  the list again. If the flag is still there it throws "Project is still hidden. Try opening it again
  to restore it." Call it before opening a folder of a hidden project, as the app does.
- **Kept current.** After a hide or an un-hide, `controlFolder()` is read again
  (`info.get`); `hiddenProjectIDs()` follows each reply and read. `refreshHiddenProjects()` and
  `refreshControlFolder()` read on demand. That covers what ext's `HostProjects` kept its own copy for,
  so it can call `host.hideProject` / `host.unhideProject` and read the host's lists. The app has no
  hide event ("Only this app hides a project"), so another client's hide shows at the next sync or
  refresh.

**Host callouts** (`sidebar/availability.ts`, `sidebar-workspace-list.tsx`)

| `availability()` | When | Message | Retry |
|---|---|---|---|
| `version` | the tunnel reports `versionMismatch`, or the subscription failed with `version_mismatch` | OpenCode version is not supported | none |
| `refused` | the event subscription `failed` with any other code | OpenCode session subscription failed | `events` (re-subscribes) |
| `unavailable` | events `upstream_down`/`disconnected`, or the session read failed with `opencode_unavailable`, `opencode_stopped` or `location_not_ready` (along `cause`s) | OpenCode is unavailable | `refresh` after a failed read; none while the daemon reports OpenCode down (it recovers by itself) |
| `error` | the session read failed otherwise | Could not load sessions | `refresh` |
| `loading` / `connecting` / `disconnected` / `ready` | syncing / not synced yet / link offline or errored / fine | none | none |

- **Retry.** The app's callout offers Retry when `availabilityRetry()` is set, plus "Host settings".
  `retryAvailability()` does what it says. It offers nothing for a version mismatch; for any other
  refusal its Retry calls `retryEvents()` (the app's `store.retryEvents()`): true when a retry went
  out or one is pending, false when nothing was refused or the transport can't retry.
- **Tunnel state.** It comes from the daemon client's `opencode.getState()/subscribeState()`, through
  the optional `HostTransport.eventsState/onEventsState/retryEvents`. The connection facade follows a
  replaced client.
- **Daemon out of date.** `daemonOutdated(appVersion)` is the app's callout for a daemon older than the
  app. Both must be semver; core's own `APP_VERSION` is not, so pass the app's version.

Buckets: `needs_input | failed | usage_limited | running | waiting | attention | idle | done | unknown`.
Their labels are `Needs You`, `Failed`, `Usage limited`, `Working`, `Waiting`, `Ready to review`,
`Idle`, `Done` and `Unknown`. Icons are names (`alert | dot | check | x | minus | question`) and tones
are `idle | warning | running | waiting | success | muted | danger`; map both to `src/ui` icons and tokens.

## SessionTimeline

```ts
class SessionTimeline {
  sessionID: string;
  state(): "loading" | "ready" | "error"; error(): string | null;   // a read the connection ended stays loading, and goes again once the host is back
  syncState(active?): TimelineSyncState;         // the sync toast: loading | reconnecting | catching_up (quiet?), or null
  syncCause(): SyncCause;                        // open | reconnect | resume | repair: why the current or last read started, or why the stream went down
  seedKept(); cachedPage(): CachedSession | null; reading(): boolean;   // Chat cache: show the kept page; the page to keep; a read for the screen in flight
  notFound(): boolean;                           // the host says the session does not exist (incl. after session.deleted)
  stagedRevert(): boolean;                       // a revert waits for a rewind (info().revert)
  messageIDs(): readonly string[];               // loaded ids without prompts queued for delivery (steering prompts stay)
  historyEpoch(): string;                        // "<sessionID>:<n>": n grows when a listed message leaves (Find, prompt index)
  forkBefore(throughMessageID): string | undefined;   // fork-boundary.ts; throws when the reply is not loaded
  latestRewindTarget(): string | undefined;      // the command center's "Rewind latest turn" message
  info(): SessionInfo | undefined;
  messages(): readonly MessageInfo[];            // oldest → newest, live deltas applied, queued prompts last
  inbox(): readonly InboxItem[];                 // queued prompts not delivered yet
  rows(): ChatRow[];                             // the stream's rows, memoized per message
  stream(): ChatStreamSnapshot;                  // { items, head, running, turnId }; prompts queued for delivery left out
  retry(): { attempt, at, error } | undefined;
  hasOlder(); loadingOlder(); loadOlder(): Promise<void>;   // 20 per page (fewer within the host's budget), like the app
  olderError(): string | null;                   // the last older-page read's failure (historyPagination error), cleared as the next one starts
  backgroundCommand(): BlockingCommand | null;   // "Move to background" once a blocking shell or script ran 3 s
  permissions(); forms(); status();
  load(): Promise<void>;                         // re-read the latest page
  release(): void;
}
```

`ChatRow.kind` is one of `user_message | assistant_message | thought | tool_call | todo_list |
compaction | notification | agent_message | peer_message`.

- **Row keys.** A row's key is stable and namespaced by message (`<messageID>:tool:<callID>`,
  `<messageID>:text:0`, …).
- **Tool calls.** A tool row carries `props.detail: ToolCallDetail`, one of `shell | read | edit |
  write | search | fetch | sub_agent | plain_text | generated_media | question | unknown`. Its status
  is `running | completed | failed | canceled`.
- **Stream items.** `StreamItem` mirrors the app's stream items.
- **Paging.** The first page is `{limit: 20, order: "desc"}`, reversed. Older pages follow
  `cursor.next` and are reversed too. Pages go through `host.readMessagePage` (the page budget and
  the message index, below).

Fork and rewind notes (app `session/screen.tsx`, `session/rewind.ts`, `session/fork-boundary.ts`,
`session/fork-transcript.ts`, `components/rewind-menu.tsx`, `components/assistant-fork-menu.tsx`,
`command-center/rewind-registration.tsx`, `components/archived-agent-callout.tsx`):

- **Fork.** `fork` is `POST /api/session/{id}/fork` with `{ before? }`. `before` is exclusive, and no
  `before` forks the whole session. Side chat forks the whole session (`openSideChat`, below). The reply footer's fork menu (`AssistantForkMenu`) is `forkReply`
  (native) or `forkTranscript` (transcript). `forkReply` uses `forkBefore`: the message after the
  reply, or the one after its closing idle record. The app then opens the fork's route.
- **Transcript fork.** Pages run newest first, 200 at a time, with their own budget, and halve on the
  tunnel's `too_large`. The text is kept within 100,000 UTF-8 bytes and becomes an inline "Chat
  history.txt". The new-session draft and route stay with the app. Core has no tool display model,
  so pass `describeTool` (the timeline's `buildToolCallDisplayModel` fields) to name calls as the
  app does.
- **Rewind.** The rewind is `revert/stage { messageID, files }`, then `revert/commit`, then a
  re-read of the session and its timeline. Native OpenCode has no atomic rewind, so a failed commit
  is `RewindIncompleteError` and the stage stays; the app never calls `DELETE …/revert`. The menu
  has three items: "Rewind conversation" (`files: false`), "Rewind conversation and files" (`true`),
  and "Rewind files", which is always disabled. The command center confirms with
  `rewindConfirmation(files)` and checks `latestRewindTarget()` again before it runs. A staged
  revert shows `STAGED_REVERT_NOTICE`, hidden while a rewind runs. With `attachments` the prompt's files
  come back from the bytes OpenCode keeps on the message, prepared before the stage, so a file that can't
  be brought back fails the rewind with the history whole. While it runs the screen holds the draft
  (`draft.hold()`): a prompt sent between the stage and the commit is deleted by the commit, or stops it.
- **Unarchive.** The plugin archives a whole branch and restores one session per call. The app reads
  the archive when Unarchive is pressed and restores the session, then each archived child, depth
  first. A failed archive read restores the session alone; a child's failure ends the walk. The app
  shows the error inline unless the session itself is already back (then as a toast).

## Chat cache

The chat cache (app `opencode/cache.ts`, `replica-cache.ts`, `tail-store.ts`, `preload.ts`,
`index.ts` `CACHE_SAVE_INTERVAL_MS`, `runtime/host-runtime.ts`), mapped onto core's stores. A replica envelope per host would hold the catalog, pending inputs, the open chats' pages and a resume point, with one entry per chat for the rest; core has no replica, so there is only the per-chat store.

- **Kept pages** (`cache/tail-store.ts`): each opened chat's newest page
  (`CACHE_MESSAGES`, 20 messages, its inbox and `hasOlder`) is its own entry, up to 20 per host
  (`TAIL_ENTRIES`, least recently used first, the preload's before any of an opened chat), none older than 14 days (`TAIL_AGE_MS`), 16 MB of
  characters per host (`TAIL_CHARS`) and 2 MB per page (`TAIL_ENTRY_CHARS`, the largest size whose
  parse, validation and projection stays under 16 ms median on the fixture runner: 4 ms at 1 MB,
  10 ms at 2 MB, 22 ms at 4 MB, 32 ms at 8 MB). Pages are never trimmed. An unchanged page isn't
  written again. A corrupt, truncated or mismatched page is removed from the index and storage and
  the chat reads fresh.
- **Shown only while unchanged** (`SessionTimeline.seedKept`): an opened chat that is still on its
  first read, with no messages, shows its kept page when the host's catalog has the chat at the
  `time.updated` it was kept with. `state()` stays "loading" until the host's page lands and replaces
  it, or until the check finds the chat unchanged (`probeUnchanged`: its record and newest message, the
  kept page staying as it is, no page read); `messages()` is the kept page meanwhile, so "Loading conversation" doesn't show. A chat opened
  before the catalog arrives shows it once the catalog confirms it (`HostStore.sync`). A kept page
  is never written back as read: `cachedPage()` is null until the host's read lands.
- **Saves** (`HostStore.noteTailChange` / `flushTails`): a chat whose newest page changes saves after
  250 ms of quiet, and while it keeps changing (a reply streaming) at most every 10 s
  (`CACHE_SAVE_INTERVAL_MS`); a run's end saves after the quiet alone. `setVisible(false)` (the app going to the background,
  `core.setAppState`), leaving the chat (its last release) and `dispose` (quit) save at once. The replica
  saves 250 ms after a sync, a card or a project read. A later catalog change (`setCatalog`) saves, at most
  every 10 s, only for a session added, removed, archived or renamed; anything else waits for the app to hide
  or quit, which also writes a due save at once.
- **Dropped**: a `session.deleted` drops the chat's page; each catalog read drops the pages of chats
  it no longer lists or lists as changed since (`prune`). Removing a host or changing its password
  clears its pages (`core.ts`: `clearTails`), and once saved hosts load, pages of hosts no longer
  saved are swept (`sweepTails`).
- **Flushes**: `host-runtime` flushes map to the saves above.
- **Storage** (`cache/tail-storage.ts` `deviceTailStorage`): the scoped store is
  SQLite on phones and IndexedDB on desktop and web, off the JavaScript heap. Core keeps one file per
  entry under `${dataDir}/opencode-tails` wherever the device has a data folder (the Mac, iPad and
  phones; NSH grants native files on iOS and Android), read only when its chat opens. NSH Storage
  holds 5 MB per app in memory, shared with settings, hosts and drafts, so it is the fallback only: the
  web and phones without a data folder use it with `PHONE_TAIL_CHARS` (1 MB) per host and per page,
  and the files fall back to it with that budget when a file call is refused. Pages Storage kept move
  to the files on first use. A desktop with no data folder (headless tests) keeps none, quietly. `createCore({ tails })`
  takes another store (`memoryTailStorage()` in tests); null, or `persist: false`, keeps none.
- **Kept values** (`cache/kept-store.ts`): Trustme's agents, people and automations and a session's last
  `work.state`, one entry each under `opencode-kept:<host>:<name>` in the same files, stamped with the person
  they were read for (`HostStore.setPerson`; the replica carries it too). `ExtResource(label, read, hostKept(host, name))`
  shows its kept value (`showKept`) until a read answers and saves each changed answer; `HostStore.onCacheDropped`
  takes an unanswered kept value off screen when another person's cache is dropped. 64 entries and 4 MiB per host.
- **The device budget** (`cache/tail-storage.ts` `CACHE_BUDGET_CHARS`, `hostShare`): 100 MiB for every host's
  pages, replica and kept values. `createCore` gives each host 70% / 15% / 15% of its share (the budget over the
  number of hosts), held to the usual caps (`TAIL_CHARS`, `REPLICA_CHARS`, `KEPT_TOTAL_CHARS`). The data folder is
  created 0700. `features/hosts/offline-note.tsx` shows `HostStore.updatedAt()` as "Offline · last updated" (the
  replica's `at`, then the moment the host went away); [offline](../../../../docs/connected-hosts.md#offline-the-last-data).
- **Idle preload** (`cache/preload.ts`; `HostStore.startPreload`, started by `createCore` on iOS
  and Android for every host, and on macOS, Windows and Linux for remote hosts only: `preloadsHost`
  skips the local daemon, which opens in about 10 ms; never on the web, and the `preload` option
  overrides): while the app is idle, the newest page of each of the host's 20 newest main chats
  (`PRELOAD_ROOTS`; never subagents, `parentID`, or Side chats), one read at a time, newest first.
  A chat that changed is read 2 s after its latest change, a running chat after its run ends. Nothing
  is read until touches and the host's own reads have been quiet for 1.5 s, while an open chat loads
  (`SessionTimeline.reading()`), or under Low Data Mode or Data Saver (`reducedData(true)`, NSH's
  `network().constrained`, reactive: the reads wake when it changes; desktops read it too). A touch
  or a read for the screen (`HostStore.noteScreenRead`) stops the read in flight.
- **Touches** (`cache/interaction.ts`): the app shell reports touches and scrolls with
  `noteInteraction()`. Until it does, the preload only waits
  for the host's own reads.

Gaps:

- The replica envelope (cache/replica-store.ts, v3 under a versioned `opencode-replica:<host>:v3:data`
  key; v2 data is left untouched and ignored) keeps the catalog (up to 500 sessions), pending cards,
  projects, hidden projects, the control folder and folder identities, seeded together at cold start
  so the sidebar releases rows without waiting for `location.get`. Every connect revalidates them:
  a fresh answer replaces its seed once, without an empty state in between. It does not persist a
  resume cursor or folder forms; a cold start re-reads them from the host.
- Phones keep 1 MB of chat pages and up to 256 Ki characters of replica per host in NSH Storage. The caps leave room for settings and drafts.
- The in-memory warm set (`HostStore.warmStored`, `WARM_ROOTS` chats) holds at most `WARM_CHARS` (8 MiB
  of stored characters) together, newest chats first; pages are up to 2 MB, so twelve would take 24 MiB.
- The file storage isn't run by `nsh test` (no `${dataDir}` there); the unit tests use the memory
  store. The web keeps 1 MB per host in Storage, where OPFS files could keep more, because NSH gives
  the web no `${dataDir}` root.
- NSH has no idle callback: the preload's "idle frame" is the next event-loop turn.
- Desktop: NSH has no reload menu, and quit is `dispose`.

## Phone chat switching

The "instant switch" (`opencode/index.ts` `lingerLeft`, `holdRunning`, `pullRoots`, `upstream-adapter.ts` `warmStored`, `showsAtOnce`, `isSettled`, `heldFailure`, `preload.ts` `pull`), so a chat tapped in a phone's sidebar opens with its rows in its first frame.
"Live" here is a timeline the host store keeps open (`openSession`'s hold): its events apply as they come.

- **Left while running** (every platform; `HostStore.releaseHolder`): a chat whose last screen
  leaves while it runs keeps its timeline, since its events are the only copy of its reply so far. It
  goes at the first change of what the screens hold after it is idle or deleted (an unknown status
  while the host is away keeps it). A screen that opens it again takes the timeline back with its
  rows, without a read.
- **Running root chats held** (phones, where the preload runs; `holdRunning`, `runningRoots`): the
  newest running main chats (never subagents, archived chats or Side chats) stay live, read once, so a
  switch to one shows its reply as it streams. A chat that starts running joins at once; one that
  ends leaves with the next change. Nothing joins while the host is away or under Low Data Mode or
  Data Saver. Left and held chats share one cap, `LINGERING_SESSIONS` (6): the one that ran longest
  ago goes first. Each costs a phone about 13 KB a minute while it runs.
- **A held read fails** (`noteReadFailure`, from `SessionTimeline.load`): a chat kept without a screen
  whose read the host refuses is let go, and a running one is not held again until its run ends.
- **Sidebar pull** (`pullRoots`, `preload.ts` `pull`): opening a phone's drawer reads the newest
  root chats that changed (`PULL_ROOTS` 6) at once, between the host's own reads and through the
  reader's touches, for `PULL_MS` (5 s) and at most once in it; and it reads the stored pages of the 12
  newest (`WARM_ROOTS`) into memory (`warmStored`). `SessionTimeline.seedKept` takes such a page as
  the timeline opens, so the screen draws it in its first frame; a page only in storage arrives
  after it.
- **Shown kept pages** (`seedKept`, `isSettledPage`): a kept page shows only for a chat not running
  whose page ends at a finished reply.
- **Drawer hold** (`showsAtOnce`; src/features/sidebar `holdsDrawer`): the drawer stays over a switch
  to a chat that is open with rows, or settled with a page in memory or stored at its catalog
  entry, until it draws them, at most 100 ms (src/app `DRAWER_HOLD_CAP_MS`).

Limits:

- `RUNNING_RETRY_MS`: core's demand changes (`EventHub`) cut no read off, so a running chat's join does not need to be delayed while reads are in flight.
- `seedLanding` / `SEED_WAIT_MS` (the tap waits up to 50 ms for kept rows to land before it
  navigates): here the rows a switch can show at once land in the timeline as it opens, in the tap's
  turn, and one commit draws the screen with them.
- `applyLeases` and `NativeTailCover`: React's selection flush and a cover over the list's first
  layout. Opening the timeline is the selection (`warm.ts`), and NSH's bottom-aligned `List` draws
  the newest rows in place in its first frame.
- Held chats join oldest first, so once seven run the trim keeps the six newest.
## Message index, Side chat and background work

**Message index** (opencode/message-pages.ts, message-index.ts, message-content.ts,
agent-stream/history-placeholders.ts):

- **Paging.** `host.readMessagePage(request)` is the app's page reader. It reads `message.list`
  within the session's page budget (`host.messagePageLimit(id)`: unset until the tunnel answers
  `too_large`, then halved each time, kept while the session's timeline is open). A page still too
  large at one message comes from `sessions.message_index` (`api.messageIndex`): the message's
  entry, then its content in 2 MiB chunks checked against the entry's size and hash.
  - A message over 32 MiB, one without a hash, or one the host calls `too_large` becomes a
    placeholder (`messagePlaceholder`: a user message reading "Message too large to show here",
    `metadata.hoorseMessageTooLarge`).
  - History that changes mid-read throws `SnapshotChangedError` ("Session history changed while
    loading. Try again.").
  - `SessionTimeline.load`/`loadOlder`, the transcript fork (which starts from the open session's
    budget) and the task scan all read through it. `hasOlder()` compares a page with the limit it
    was actually read at.
- **Placeholders in the stream.** `createNativeHistoryStream` (used by `stream()`) gives each
  placeholder a warning notice row `<messageID>:too-large` where the message was. An oversized
  synthetic or idle record keeps its place in the turns; an oversized user or assistant message
  doesn't become a row.

**Side chat** (side-chat/host.ts, source.ts, opencode-session-stream.tsx `useSideChatCreatedAt`):

```ts
host.openSideChat({ sessionID: scope, key?: panelScopeKey }, parentSessionID = scope): Promise<string>;   // fork id
host.sideChats(id): SideChatsState;   // tracked: loading | ready { rev, sessionIDs } | error (own annotation invalid)
host.closeSideChat(scope, sideChatID, confirm): Promise<boolean>;   // archiveBranch + "side-chat.close"
host.sideChatCreatedAt(id, scopeSessionID?): number | undefined;   // stream() hides messages created before it
```

- **Open.** `openSideChat` forks the parent, renames the fork "Side chat" (`SIDE_CHAT_TITLE`), then
  sends `annotations.apply { sessionID: scope, ops: [{ op: "side-chat.open", sessionID: fork }] }`.
  Showing it in the side panel is the caller's (`openInSidePanel`).
- **Retries.** A failed step leaves the attempt to resume. Attempts are keyed per host, scope key
  and parent; calls made while one runs share it. A retry reads the acknowledged fork again
  (`session.get`): one that is archived or gone is forked anew, and a title changed meanwhile is
  kept.
- **Close.** `closeSideChat` archives the branch the way `archiveBranch` does. It fails with "Side
  chat was not archived" unless the reply lists the session, then sends `side-chat.close`. Both
  re-read the scope session.
- **The stream.** A Side chat's `stream()` leaves out the messages it inherited from the fork
  (created before it was).

**Background work** (background-work/jobs.ts, host.ts, tool-calls/background-command/model.ts,
composer/task-list/native-todos.ts, subagents/use-subagents.ts):

```ts
host.backgroundJobs(id): SessionBackgroundJobs;   // retain while shown; state(): ReadState<readonly JobInfo[]>; data(); refresh()
host.refreshBackgroundJobs(id): Promise<void>;
host.launchedSubagents(parentID): ReadonlySet<string>;   // tracked: children of running subagent jobs
host.cancelJob(jobID, signal?);                  // experimental.job.cancel (the item's stopToken)
host.readShell(id, shellID, signal?): Promise<ShellDetails>;   // shell.get at the session's folder
host.moveToBackground(id, signal?);              // session.background
timeline.backgroundCommand(): BlockingCommand | null;   // { itemId, started, count }: the offer, after 3 s
host.sessionTodos(id): SessionTodos;             // retain while shown; state(): ReadState<TodoEntry[]>; refresh()
```

- **Jobs.** `backgroundJobs` lists `experimental.job.list { sessionID, descendants: false, status:
  "running" }`, oldest first, then applies `experimental.job.updated` events (`applyJobUpdate`).
  Updates that arrive during the read are applied to its answer. Finished jobs stay, up to the
  newest 10.
  - Every kind is covered (the event parser: shell, subagent, image, video, codemode). Retained, it
    leases the session's event tier; `reset` reads again, `resumed` keeps the list.
  - "Waiting" reads the running jobs of every kind (`sessionRunningJobs`), the badge model too.
- **Move to background.** `backgroundCommand()` offers the running assistant message's shells that
  have a `shellID` and its Code Mode `execute` scripts running as a job (`metadata.background`; held back
  while the session has a pending permission) once the first has run 3 s by the host's clock. When the
  host's clock is ahead, it waits at most 3 s here. The app reads it only while the session runs and is
  writable. See [background commands](../../../../docs/opencode.md#background-commands).
- **Tasks from all pages.** `sessionTodos` reads `session.get`, then pages back through the
  assistant messages, 50 at a time (all types from the rewind point after a rewind), to the last
  successful `todowrite`.
  - A finished scan is kept in Storage `@hoorse:todo-scans` (128 sessions) and confirmed next time
    by one probe of the newest assistant message.
  - It reads again after that session's `session.tool.success` carrying `metadata.todos`, after a
    `session.revert.*` and after a reset. A resumed stream keeps it.
  - The app shows the stream's tasks until it is ready (`seed`) and starts it 1.5 s after first
    paint.

## Problem reporting

`src/core/problem-log/` is gone: apps no longer send their own errors, stalls and slow-open reports to hosts, and Settings → Logs shows only each
host's own problems (`ext/logs`: `hostProblemGroup`, the host's problem groups).

## Sidebar

```ts
class SidebarPrefs {                             // memory only: which status groups are collapsed; Done ("status:done") starts collapsed, every other key open
  collapsed(key); toggleCollapsed(key);          // collapsed(key) is the effective state (the DEFAULT_COLLAPSED map, Done true, else false);
                                                 // toggleCollapsed flips that effective state, so it works on a group with a default
}
function createSidebarModel(core): SidebarModel;  // call in a component body (owns computeds)
interface SidebarModel {
  tree(): SessionNode[];                         // all hosts
  allProjects(): SidebarProject[];               // sorted; nodes are trees
  projects(): SidebarProject[];                  // the same; nodes are sidebar rows
  statusGroups(): SidebarStatusGroup[];          // { key, label, nodes }
  bucket(node): StatusBucket;                    // rolled-up
  model(node): StatusModel;                      // the row badge (statusIconModel of the rollup)
  rollup(nodes): StatusBucket | null;            // a project's / group's badge
  quietness(node): StatusBucket;                 // "idle" when the row and its subtree are quiet
  canMarkDone(node): boolean;                    // offer "Mark as done" on this row
  folders(): SidebarFolders;                     // { identities, pending, needsAttention(node) }
}
// Pure: buildSidebarProjects(hosts, nodes?, folders?) and buildSidebarFolders(hosts, tree, memory?)
// rollupBuckets(hosts, roots, purpose = "display" | "quietness")
// nodeQuietness(hosts, node), canMarkNodeDone(hosts, node): rows without a SidebarModel (history)
// hostBadges(hosts, enabled): Map<hostId, { hostId, label, color, showLabel }>, badge-less hosts absent
interface SidebarProject { id; key; serverId; name; directory; iconDataUri; iconColor?; nodes }
```

Project rules (the app's `sidebar-model.tsx`):

- **When projects show.** A host contributes projects only once it is online and synced. A
  disconnected host keeps its last-known sessions.
- **Which projects.** `projectOptions(projects, controlFolder)` once the control folder is known,
  which drops the control folder's project. Sessions without a known project group by projectID,
  named after their folder.
- **Worktrees** group under the project that recorded them.
- **Order.** Projects sort by name (numeric, case-insensitive); OpenCode's global project is named `/`.
  Sessions sort newest created first. There is no saved or manual order, and no host or project filter.
- **Same-folder children** have no row of their own.
- **Status groups** sort newest activity first (`busy ?? idle ?? created`).

## Usage (sidebar footer)

`stores/usage.ts` is the Usage row of the sidebar footer (`usage/sidebar-item.tsx`
`HostUsageItem`, `usage/source.ts` `useUsageReports`). It composes the Settings → Usage implementation in
`src/core/ext/usage` and is **not exported from the barrel**, so the barrel does not depend on `ext`:

```ts
import { sidebarUsageAverages } from "src/core/stores/usage";
cleanup(claudePool(host).retain());              // keeps the Claude pool live (src/core/ext/usage/store)
const averages = sidebarUsageAverages(host, deviceSettings().usage);  // tracked; [] → show nothing
// each: { sourceId: "claude", label, percentText, valueText, windowLabel, tone, … }
hostClaudePool(host);                            // ReadState<CcProxyQuota>
```

- **Order.** The Claude pool is this row's only figure (the sidebar strip adds OpenCode and OpenDesign
  itself). A failed pool read shows "Claude: cc-proxy not running" (or the reason).
- **Claude pool path.** The newest deployed app reads it through the plugin
  (`ccproxy.quota.get`), made stale by `rpc.opencode-improved.ccproxy.event`. While it reports
  `unavailable`/`timeout` it reads again after 5 s, doubling up to 60 s. The installed daemon refuses
  the older cc-proxy requests ("reads the Claude pool through OpenCode now"). Only when the plugin lacks
  the method does it fall back to `ext`'s daemon-path `claudePool(host)`.
- **Dependency.** If the `usage` exports of `src/core/ext` change, this module stops compiling; the rest of core
  does not.

## Catalog (agents / models)

```ts
class FolderCatalog {
  state(): "idle" | "loading" | "ready" | "error"; error();
  agents(); visibleAgents();                     // visible = !hidden && mode !== "subagent"
  models(); selectableModels();   // selectable = enabled && not deprecated
  providers(); defaultModel(): ModelRef | null | undefined; model(ref);
  refresh(): Promise<void>;                      // also on agent/model/provider.updated events
}
```

`holdCommandCatalog(directory)` gives a folder's command names and skill ids (`CommandCatalog`:
`commands()`, `skills()`) to a view that reads them now: a session's reply hints while its chat can
write (agent-commands `commandCatalogQuery`). The first holder reads `command.list` and `skill.list`
together; held, the catalog reads again on its folder's `command.updated`, `skill.updated`,
`config.updated`, `plugin.updated`, `mcp.tools.changed`, `mcp.status.changed` and the plugin's MCP and
config events (data/freshness.ts), on a `reset` frame and on reconnecting. Released by the last holder
it is stale, and the next holder reads it again while showing what it had.

## Composer and attachments

Routes and limits are documented in `packages/app/docs/client-api.md` §5.5. The composer is implemented in `attachments/prompt-file.ts` and `session/attachments.tsx`.

- **Commands and skills.** `listCommands` and `listSkills` read `GET /api/command` and
  `GET /api/skill` at the folder. Both answer `{location, data}`, and core returns `data`.
- **Running a command.** `runCommand` posts `session.command`, which returns 204 like a prompt; the
  run arrives as events. An unknown command is a 404 `ApiError`.
- **Mentions.** `sendPrompt` and `runCommand` pass `skills: [{ id, mention? }]` and
  `agents: [{ name, mention? }]` through unchanged. Empty lists are left out.
- **@-files.** `findFiles` is `GET /api/fs/find` (`query`, `limit`, optional `type`). Paths are
  relative to the folder, in OpenCode's ranking.
- **Queued prompts.** `sendQueuedNow` ("Send queued message now") is
  `PATCH …/inbox/:id {delivery: "steer"}`, and `cancelQueued` is `DELETE …/inbox/:id`. Both return 204.
  The timeline updates from `session.inbox.delivery.changed`, `delivered` and
  `session.inbox.cancelled`. Changing an item that was already delivered is a 409.
- **Permissions.** `setPermissions` is `PATCH /api/session/:id {permissions}`. The route returns 204,
  so the rules go into `host.session(id)` at once and the session is read again; the
  `session.permissions` event confirms them.
- **Attachments** (`model/prompt-files.ts`, the app's rules):

  | Rule | Limit |
  |---|---|
  | All files in a prompt (`PROMPT_FILES_MAX_BYTES`) | 4 MiB. Checked from `byteSize` before anything is read or uploaded; pass the draft's bytes as `usedBytes`. |
  | Sent inline as `data:` (`PROMPT_INLINE_MAX_BYTES`) | 256 KiB. A larger file is uploaded and sent as `file://<host path>`. |
  | One upload (`FILE_UPLOAD_MAX_BYTES`) | 50 MiB (the daemon's limit) |
  | Text plus files as base64 (`PROMPT_TOTAL_MAX_BYTES`, `assertPromptSize`) | 7 MiB |

  - **Images.** An image keeps an inline `previewUri` even when it is uploaded.
  - **Uploads.** They go through the daemon's `file.upload` (needs `files.write`), which throws its
    own refusal message.
  - **Which host.** Every prepared file carries its `hostId`.
- **Folder files** (`folderFile`, `attachFolderFile`).
  - **Reading.** Through the folder service, up to 4 MiB + 1 bytes, so a file that is too large is
    refused.
  - **Selection.** The whole file, or `{ kind: "line_range", startLine, endLine }`, named
    `path · 3-9`.
  - **MIME type.** The app's `getMimeTypeFromPath`: raster images by extension, otherwise
    `application/octet-stream`.
  - **Folders.** `attachDirectory` sends the folder's `file:` URI (`application/x-directory`, size 0),
    and OpenCode expands it.

## Add project

The rules live in `model/add-project.ts`. The flow's host calls are on HostStore. The page stack
(`add-project-flow/model.ts`) is UI state and stays with the feature.

- **Hosts.** `addProjectHosts(core.hosts(), { canBrowse? })` returns the online hosts as
  `{ hostId, label, canBrowse }`. `canBrowse` defaults to false because nsh's `Picker` has no folder
  dialog.
- **Methods.** `buildAddProjectMethods(host)` returns them in the app's order, with its wording:
  Search for directory, Browse (only with `canBrowse`), New directory.
- **Search.** `suggestDirectories(query)` sends exactly what the app sends (`folderSearch`, folders
  only, 30 rows).
  - **Absolute query.** It searches the parent folder for the last segment.
  - **Anything else.** It searches the home folder by name.
  - **Picker rows.** Merge the results with
    `buildProjectPickerOptions({ recommendedPaths: host.recommendedProjectPaths(), serverPaths, query })`.
    A typed absolute or `~` path comes first.
  - **`~` paths.** A typed `~/x` expands against the HOST's home (`homeDirectory()`), never this device's,
    so the row shows the folder it opens and does not repeat a suggestion for it. The home is read off a `~`
    search: with no folder to search, the daemon lists its home folder's own folders as absolute paths (a
    blank search lists nothing), so their shared parent is the home (`homeFromTildeSearch`). It is looked up
    when a `~` path needs it (the flow on a typed `~`, `openProject` / `resolveProjectFolder` as a
    backstop), shared by concurrent callers and kept once found; a lookup that fails or finds nothing is not
    kept, so the next `~` path asks again. That search is best effort (a loaded host answers it empty at its
    2 s deadline), so the path goes to `location.get` as typed when the home is unknown, and the daemon
    expands it against its own home: only `location.get` does, every other folder is absolute.
- **New directory.** `createProjectDirectory(parent, name)`:
  - checks `directoryNameError` first ("Enter a directory name");
  - resolves the parent (`location.get`);
  - then creates it with `transport.createDirectory` (the daemon's `fs.entry.create`, directories
    only).

  Errors read `"name" already exists` or "This folder no longer exists.".
- **Open.** `openProject(path)`:
  - reads the folder with `location.get` (`api.folderLocation`);
  - restores its project if it was hidden (`unhideProject`) and reads the hidden list again;
  - returns `{ directory, projectID }`.

  It throws "This folder no longer exists." for a missing folder and "Host is disconnected." when the
  host is offline. Start the new session in the returned folder; OpenCode creates the project with
  its first session.
- **Helpers.** `shortenPath`, `describeDirectory`, `joinDirectoryPath`, `filterAddProjectHosts`,
  `isOpenableProjectPath`, `buildWorkingDirectorySuggestions`.
## Notifications

The shared `protocol/session-notification.ts`, guarded (see Notes, "Missing Intl pieces"). Import
it from core (`notifications.ts`), never directly:

```ts
readSessionAttention(event): SessionAttention | null;   // completion, failure, permission, question
buildSessionNotification({ serverId, attention, session, assistantText? }): { title, body, data } | null;
buildSessionPushNotification(...); sessionAssistantPreview(page, eventID?);
host.completionPreview(sessionID, eventID?): Promise<string | undefined>;
host.sessionNotification(attention): Promise<{ title, body, data } | null>;
```

- **Completion bodies.** These are what the daemon puts in the desktop's completion notifications
  (server `push/opencode-push.ts`). `completionPreview` reads `GET /api/session/:id/message?order=desc&limit=10`
  and keeps this execution's assistant text, found by the event's `evt_…` id (its idle marker is
  `msg_…`). There is no preview without an event id, and a failed read gives none (it is optional).
- **`sessionNotification(attention)`** reads the session (catalog, else `GET /api/session/:id`) and
  the preview for a completion. It then builds "Session completed: <title or folder>" with the reply
  as the body, cut at 240 characters with fenced code removed. Failures, permissions and questions
  use their own text. Which events to show (the session on screen, sub-agents, repeats) stays with
  the caller.
## Files and git

```ts
interface FilesApi {
  list(cwd, path): Promise<DirectoryListing>;    // entries: { name, path, kind }
  read(cwd, path, maxBytes?): Promise<FileContent>;  // { bytes, mime, size, path, kind: text|image|binary, modifiedAt, revision }
  text(content): string;
  find(cwd, query, { limit = 100, includeFiles = true, includeDirectories = true, matchMode? }?): Promise<FoundEntry[]>;   // cwd sent only when given (none: the home folder, absolute paths)
  downloadToken(cwd, path): Promise<FileDownload>;   // { token, fileName, mimeType, size, path, url | null }
  delete(cwd, path): Promise<void>;                  // fs.entry.delete; throws the daemon's refusal
  watch(cwd, path, onVersion): Promise<FileWatch>;   // { initial: FileVersion, stop() }
  onTreeChange(listener: (change: FileTreeChange) => void): () => void;   // written | appeared | disappeared
}
interface GitApi {                                 // host.git; every method takes the folder first
  vcs(dir);                                        // as sent
  diff(dir, { mode?, base?, context?, untracked?, signal? }?): Promise<FileDiffInfo[]>;   // with patches
  //   FileDiffInfo: { file, patch, additions, deletions, status, more? }
  info(dir, signal?): Promise<VcsInfo>;            // { provider?: "git", branch: { current?, default? } }
  activatedInfo(dir, signal?); diffStat(dir, signal?); folderDiffStat(dir, signal?);   // the composer's +N −M pill
  // Daemon git RPCs (protocol/git.ts; host.git.*):
  status(dir); fileDiff(dir, path, { staged, originalPath?, context?, ignoreWhitespace? });
  branches(dir, { search?, limit? }?); commits(dir, { base?, limit? }?); commitDiff(dir, sha);
  stage(dir, { paths?, all? }); unstage(dir, { paths?, all? }); discard(dir, { paths, untracked? });   // UI confirms discard first
  commit(dir, { message, amend? }); checkoutBranch(dir, { branch, create?, startPoint? });
  stash(dir, { action: "push" | "pop" | "find", message?, entry? }); sync(dir, "fetch" | "pull" | "push");
}
// model/git.ts: parseVcsInfo, VcsInfo, VcsDiffMode, GitResponseError.
```

Git notes (app `changes/adapter.ts`, `changes/vcs.ts`, `composer/folder-diff-stat.ts`):

- **Response shapes.** Native VCS reads follow the OpenCode client's types (@opencode/client 2.6.0);
  a mismatch throws `GitResponseError` ("Unexpected vcs response").
- **`diff` sends the app's query.** It sends `mode` (default "working"), `untracked=files` and `base`
  when given, plus `context` only when given. `untracked: true` means "files", and `false` leaves it
  to the daemon. The installed daemon refuses `untracked=true` ("Expected Vcs.Untracked").
- **The pill.** `diffStat` sums `vcs.diff { mode: "branch", untracked: "files", context: 0 }`; an
  empty first read, like an `info` without a current branch, waits once for `plugin.updated` (or one
  second) and reads again. `folderDiffStat` is null outside a repository or without changed lines.

File API notes:

- **Listings.** A listing comes back as the installed daemon sends it, through OpenCode's
  `/api/fs/list`. A relative request answers with folder-relative paths: `list(cwd, ".")` gives
  `src`, and `list(cwd, "src")` gives `src/core`. An absolute request answers with absolute paths.
  `listing.path` is the normalized request. Directories come first, then names. An entry has no size
  or time: read the file, or `watch` it, for those.
- **Kinds.** `.png/.jpg/.gif/.webp/.svg` read as `image`. Bytes that are not UTF-8, or that contain
  NULs, read as `binary` (`application/octet-stream`). `.json` reads as `application/json`, and
  other text as `text/plain`.
- **Paths starting with `~`** are escaped (`./~x`), as the app does: the daemon reserves `~` for home.
- **Read-only apart from Delete.** Files have no write, create, rename or duplicate (Add project's New
  directory is `host.createProjectDirectory`, the daemon's `createDirectory`); `delete` moves a file or
  folder to the daemon's Trash when it has a Trash command and deletes permanently otherwise (`fs.entry.delete`;
  the daemon advertises the choice in `server_info.deleteMovesToTrash`; it refuses the folder root, paths
  outside it and symlink escapes). Every transport provides them: the daemon always serves file search, download tokens, file
  subscriptions, folder creation, deletion and uploads, so their errors reach the caller as they are.
- **There is no directory watch.** `onTreeChange` reports watched files that appear, change or
  disappear (each carries `directories` to re-list, the way the app re-lists the parent). `watch` survives reconnects: it re-subscribes and delivers
  the new initial version as an update.
- **Downloads.** `downloadToken` gives a one-time token. `url` is the host's HTTP origin plus
  `/api/files/download?token=…`, or `null` when the host has none (the fixtures).

## Sign-in, leases, icons, project errors

**Queued prompts and the history epoch** (`stores/session-timeline.ts`)

- `stream()`, `rows()` and `messageIDs()` leave out what is queued for delivery (`queuedPromptIDs(inbox)`):
  user input with `delivery: "queue"` and other agents' queued messages (`inboxSender`).
  `messages()` still materializes them last; the composer's queue reads `inbox()`. A steering prompt
  is listed (before, `messageIDs()` dropped every pending id).
- `historyEpoch()` is `<sessionID>:<n>` (agent-stream/native-history.ts): n grows when a message
  leaves `messageIDs()` (a revert, a compaction rewrite, a reload that drops it). Older pages and new
  or delivered prompts keep it.

**Automatic Claude resumes** (`stores/pool-resume.ts`; opencode/pool-resume.ts, session/pool-resume.tsx)

- `host.poolResume(sessionID)`: `retain()` while shown. It is an `ExtResource` bound to the host (`bindToHost`) that reads
  `GET /api/experimental/automation?sessionID` through `activePoolResumeRows`, and again on that session's
  `session.execution.*`, `session.inbox.enqueued`, `session.archived` and `session.deleted`, on `config.updated`,
  `rpc.opencode-improved.config.changed` and `server.connected`, on a reset, and after a reconnect. Events of one
  tick make one read. A disconnect hides the rows; a resume brings them back without a read. A transient failure (a 503, a dropped
  connection) is read again by itself, backing off from 1 s to 30 s while the read is held.
- `rows()` lists them only while the read is ready (`usePoolResumeControls`'s `owned`). Automations
  turned off, or a daemon without the route, read as none.
- `host.cancelPoolResume(id)` reads, deletes each, reads again, and throws "Automatic resume is still
  scheduled. Try again." when one remains. `host.stopSession(id)` cancels, then interrupts; a failed cancel is
  thrown after the interrupt, which goes out either way.
  `host.refreshPoolResumes()` is the app-resume re-read.

**Images and stored originals** (`api.ts`, `media.ts`; timeline `rows/tool-images.tsx`)

```ts
api.storedMedia(hash, signal?); api.binary(method, path, options?);   // any native read of bytes
loadStoredOriginal(api, "media:<hash>", mime): Promise<{ type: "uri", uri } | { type: "too-large" } | { type: "failed" }>;
readStoredMedia(api, "media:<hash>"); keptOriginal("media:<hash>", mime);   // bytes (rejects with why); already in memory
```

- `listMessages` and `getMessage` ask for media refs, so a stored image or file arrives as `media:<hash>`
  when the host's `media_blob` is on ([wire shapes](../../../../docs/protocol-compatibility.md#prompt-size-and-tool-images)).
- Originals are kept in memory, 24 MB at most, least recently used first out, and never on disk. A failed
  read isn't kept.
- Live events carry bytes. A re-read of the same messages keeps them under the ref's name
  (`keepMediaBytes`), so an image on screen isn't read twice.
- A saved page holds what was read: the ref, or the bytes of a message only events have built.

The tunnel's `too_large` stays the `ApiError`'s `code`, and a 413 reads as `too_large` too;
`isTooLargeError(error)` tells (it also reads a raw transport error's `code`).

**Demand leases** (`events.ts`; opencode/leases.ts, `useHostDemandLease`)

- `host.lease({ folders?, sessions? })` asks the event stream for them until the returned function
  is called. `state()` is tracked: `active`, `released`, or `error` with a `DemandLeaseError`.
- **Refused up front.** A folder that isn't absolute and normalized, a session id that is empty,
  over 256 characters or `global`, or a union over 8 folders / 32 sessions (counting the per-key
  leases). An over-limit lease is admitted once another releases. A failed `update` keeps the
  previous selection.
- **Refused by the daemon** (`failed` with `bad_request`, e.g. a missing folder). The newest folder
  contribution not yet accepted is rolled back to what was accepted, until the union changes. A reset
  or resume while live marks the union accepted, and earlier rollbacks but the last are retried.
- **A deleted session** (`session.deleted`) leaves the union (`events.isSessionRemoved(id)`).
- `events.leaseSession` / `leaseFolder` (timelines, catalogs, ext) are unchanged: never refused,
  the oldest trimmed over the limits.

**Project icons** (`model/project-icon.ts`; projects/icon-validation.ts, import-project-icon.ts)

```ts
validateProjectIcon(bytes): { data /* base64 */, mimeType };   // PNG/JPEG/GIF/WebP/ICO by bytes, ≤ 512 KB, square ≤ 1024×1024
importProjectIconFromUrl(url, fetchIcon = fetch): Promise<{ override }>;   // an image, or a page's icons then /favicon.ico
detectIconMimeType(bytes); MAX_ICON_BYTES;
```

Save the override with `projects.update { icon: { override } }`. Only HTTP(S) without credentials
is fetched, on this device.

**Project-sync errors.** `host.projectsError()` is `projects.error ?? control.error ??
hidden.error`: the last read of the projects list, `info.get` or `projects.hidden.list` that
failed, from `sync()` and the refreshes. `host.retryProjects()` reads all three again.

## Fixtures

```ts
import { createFixtureCore, fixtureIds, fixtureTransport, fixtureLink, FOLDERS } from "./src/core/fixtures";
const core = createFixtureCore();               // "local" (online) + "buildbox" (goes offline → Unknown)
const host = core.host("local")!;
fixtureTransport(core).streamTurn(fixtureIds.idle);   // a user message, then real step/reasoning/tool/text events
fake.streamTurn(id, { prompt: "Fix it." });       // its user message's text; prompt: false leaves it out
fixtureLink(core).setStatus("offline");          // flip a host's connection
const fake = fixtureTransport(core);
fake.startBackgroundShell(id) / stopBackgroundShell(jobId);   // emits hoorse.background-shells.changed
fake.askQuestion(id);                            // a question form; fake.audiences.set(id, bool | Error)
fake.setFolderMissing(dir) / setFolderAlias(alias, dir);      // location.get answers (applied on next sync)
fake.streamTurn(id, { fail: true, error: { type: "provider.unknown", message: "cc-proxy: all accounts are spent; retry in 60 seconds" } });
fake.touchFile(absPath, text | bytes | null);    // another program edits a file (watchers fire)
fake.hiddenProjectIDs;                           // projects.hidden.list / projects.hide (tracked by the fake)
fake.setVersionMismatch(msg | null); fake.setEventsState({ status: "failed", error: { code, message } });
fake.eventRetries;                               // retryEvents() calls (a refused subscription's Retry; `subscribing` joins)
fake.failures.set("GET /api/session", error);    // make a route throw (e.g. code "opencode_unavailable")
fake.addRoute((call, next) => answer | undefined);   // a route ahead of the fixture's; next() edits its answer
fake.addRpcHandler((method, input, directory) => ({ output }) | undefined);   // a plugin RPC ahead of the fixture's
throw new FakeCallError(409, body);              // from either: answer with an error body (both return their removal)
fake.ccProxyQuota = quota | Error;               // the plugin's Claude pool (null: method missing)
new FakeLink(fake, { version: "0.12.0" });       // the daemon version server_info reports
fake.commands / fake.skills;                     // GET /api/command and /api/skill at every folder
fake.commandRuns; fake.uploads; fake.directoryCreates;   // session.command, file.upload and createDirectory calls
fake.generations;                                // session.generate (/btw) prompts; replies "(fixture) An answer to: …"
fake.setConnectedClients(state);                 // Devices: two fixture clients by default
fake.uploadError = "Upload folder is full";      // the daemon refuses uploads
fake.media.set(hash, { mime, data }); fake.tooLargeMedia.add(hash);   // stored originals; 413
fake.git.repo(dir) / fake.git.update(dir, (repo) => …);   // a folder's repository (FakeRepo); update emits filesystem.changed
fake.git.stage(dir, …) / discard / commit / branches / commits / commitDiff / stash / sync;   // same behavior as the daemon git RPCs, logged in repo.discards / commitMessages / stashes / syncs
fake.archiveRecovery.add(id);                    // its folder cannot be inspected: archive offers scope "local"
fake.archiveInspectionExtra[id] = { recovery: {...} };   // fields merged into its archive inspection
fake.forks; fake.reverts;                        // session.fork / session.revert.stage calls
fake.messagePageMaxLimit = 50;                   // message pages above 50 fail as the tunnel's too_large
fake.tooLargeMessages.add(id); fake.oversizeMessages.add(id);   // pages holding it are too_large; the index calls it over 32 MiB
fake.messageIndexCalls;                          // sessions.message_index calls ({ sessionID, cursor?, content? })
fake.annotationCalls;                            // annotations.apply calls ({ sessionID, ops })
fake.addJob(job) / fake.updateJob(id, change);   // any job kind; emits hoorse.background-shells.changed and experimental.job.updated (start/stopBackgroundShell do too)
fake.cancelledJobs; fake.backgrounded;           // experimental.job.cancel / session.background calls
fake.shells.set(id, { status, command, time, exit?, file, output }); fake.shellReads;   // shell.get / shell.output
fixtureLink(core).setAuthFailure("incorrect_password");   // the host reads error "Incorrect password"; null clears
```

- **`annotations.apply`.** The fake applies `unread.set`, `side-chat.open` and `side-chat.close` to the
  session's own annotation and bumps its `rev` (a copied record starts over).
- **Message index.** `sessions.message_index` answers one entry per page (a stand-in hash) and the
  message's content in 2 MiB chunks; a changed message answers `changed`.
- **Jobs and shells.** `/api/experimental/job` filters by session, kind and status; cancel marks a job
  `cancelled`. `/api/shell/{id}/output` pages `output` by character from `cursor`.
- **`isLocal()`.** The fixture `local` host plays this Mac's daemon, so `isLocal()` is true for it and
  false for `buildbox`.
- **Composer routes.**
  - `/api/fs/find`.
  - `session.command`: a 404 for an unknown command; otherwise it prompts `/<name> <text>`.
  - Inbox `PATCH` and `DELETE`: a 409 when the item is not pending; they emit the inbox events.
  - Session `PATCH`: applies `permissions` and returns 204.
- **Git.** Every folder is a repository on `main` (the fixture's home, `/` and the control folder are
  not), with two uncommitted files. `/api/vcs` and `/api/vcs/diff` answer in the daemon's
  `{ location, data }` shape and refuse a bad `mode`, `untracked` or `context` as the daemon does;
  `repo.committed` adds to the branch and committed diffs, and `repo.tooLarge` gives the daemon's
  refusal. `/api/location` gives the project (a sandbox is its own `project.directory`).
- **Turns.** `streamTurn` starts a turn the way a delivered prompt does: `session.inbox.enqueued`, then
  `session.inbox.delivered`, with a user message ("Run the tests and fix what fails."). Without it, the
  timeline never saw the turn as running (`startsExecution`). A prompt's own turn and a running
  session get no extra message.
- **Fork and revert.** `session.fork` copies the messages before `before` into a new session
  ("<title> (fork)", with `fork: { sessionID, boundary }`) and emits `session.created` and
  `session.forked`. `revert/stage` accepts user messages only; `revert/commit` truncates the
  transcript at the boundary's place (dropping queued prompts enqueued at or after it) and
  clears the stage, then emits `session.revert.committed { to }` — clients never cut locally,
  they re-read; `DELETE …/revert` clears.
- **Archive.** Archiving takes the branch (the session and its live descendants) and answers
  `{ status: "archived", sessionIDs }`. Unarchive restores one session.
  Inspections carry `recovery` and, with `scope: "local"`, `scope` and a `rev_local_…`
  revision for sessions in `fake.archiveRecovery`. An archive checks the revision for its scope.
- **Worktrees.** `/api/worktree` returns the project's sandboxes (strategy `git`), and a 404 for an
  unknown project.
- **`location.get`.** It expands `~`. A folder that is not on disk and that no project, sandbox or
  session knows is refused with "Folder does not exist".

`FakeTransport` implements `HostTransport` in memory: routes, RPCs, events, files, git and
done marks. It applies its own events with the real reducer, so the real stores run unchanged on top
of it. Prompts, permission replies, archive and the rest behave like the daemon, and a prompt
auto-streams a reply. Everything in it is synthetic.

- **Folders.** Aurora (plus a worktree), harbor-api, Signal Lab, notes (global), and the control
  folder, which is hidden.
- **`fixtureIds`.** One session per status:
  - Working, Waiting (retry), Needs You (a permission, and a question form)
  - Ready to review, Failed, Idle, Done (marked), Done (aged)
  - a parent with a running worktree child and a folded child
  - untitled, archived, and the offline host's two sessions
- **`fixtureIds.longTimeline`.** 54 messages over 3 pages, covering:
  - markdown with code, lists and a quote; reasoning
  - tools: grep, read, glob, edit with diff, write, shell (passing, failing, aborted), todowrite,
    subagent, webfetch, question, a failed tool, and a running tool that waits on a permission
  - a provider error, a compaction, a user shell command, agent and model switches, a
    background-result notice, and a prompt with an image and a file attachment
- **Queued prompt.** The working session has one.
- **Files.** Every folder has text files. `harbor-api/test/fixtures/` also holds `logo.png` (a real
  16×16 PNG, 155 bytes) and `payload.bin` (64 bytes with NULs), stored in
  `FixtureSnapshot.binaryFiles`.
- **The fake's file service** follows the daemon's rules and messages:
  - `"name" already exists`, `Invalid name`, `Name cannot contain path separators`
  - `Cannot rename the folder root` (and likewise for duplicate and delete),
    `File or folder no longer exists`
  - `Requested path does not exist` (code `not_found`), `Requested path is not a directory`
  - `Only folders inside a project can be listed`
  
  It also keeps empty folders, file versions (`revision`) and download tokens (`fake.downloadTokens`).
- **Mutating `data.files` directly** (as the Files feature's dev fixture does) still works: the fake
  reads it live.

## Tests

Each `*.test.ts(x)` runs headless as `nsh test -j 1 <file>` (a directory needs an `App.tsx`, so one file at a
time); `sh scripts/test-headless.sh` runs the whole sweep. Files are grouped by what they share, and each file
costs about a second of runner build, so related cases live in one file:

- `core-utils.test.ts`: ids, ICU-like ordering, the Intl.Segmenter fallback, stored originals, error text, app
  channel, notifications, demand leases.
- `client/tests/`: the DaemonClient on QuickJS. `wire-capture.test.ts` pins the frames the app sends,
  `connection.test.ts` its timers, `runtime.test.ts` the WebSocket factory and frame decoding,
  `opencode/tunnel.test.ts` the NSH effect rules. The client's own logic (reconnect, routes, transport, the tunnel)
  is tested once, in Bun, in `packages/client/src/*.test.ts`.
- `hosts/`: routes and backup addresses (`routes.test.ts`), the registry and probe (`hosts.test.ts`,
  `probe-client.test.ts`), the local host, the connection facade (`connection.test.ts`), the native WebSocket and
  its backpressure (`websocket-backpressure.test.ts`), wire validators and compressed frames
  (`client-wire.test.ts`), secrets and encrypted routes (`host-secrets.test.ts`), badges, host order and
  offline backoff (`host-records.test.ts`), app lifecycle (`app-state.test.ts`).
- `model/`: pure rules: `reducer`, `tree`, `status` (with its sources), `add-project`, `prompt-files`,
  `project-icon`, `host-availability`, `fork-rewind`, and the small ones in `models.test.ts`.
- `stores/`: HostStore and SessionTimeline over the fixture host (`host-store*`, `timeline-*`,
  `reopen-growth`, `inflight-verified`, `fork-rewind`, `side-chat`, `session-pins`, `background-work`,
  `composer-actions`, `chat-cache`, `message-index`, `pool-resume`, `read-session`), the host's reads in
  `host-data.test.ts` (archive, git, files, devices) and the small stores in `small-stores.test.ts`.
- `cache/`: kept pages and replicas (`cache-stores.test.ts`), the phone preload (`preload.test.ts`).
- `ext/`: Settings, Usage, Machine, Logs, MCP, Automations and Projects (one file per area).
- `smoke/app-state-smoke.test.tsx` runs on NSH's lifecycle; `smoke/core-smoke.test.tsx` and
  `ext/smoke/ext-smoke.test.tsx` need a live daemon and are not in the sweep
  (`nsh test --target macos src/core/smoke/core-smoke.test.tsx`; read-only, skips if the daemon is down).

## Notes

- **QuickJS has no ICU collation.** `localeCompare` compares code units and ignores its options
  (`"a".localeCompare("B") === 1`), and there is no `Intl.Collator`. Sorts that must match the app
  therefore use `compareText` (`collate.ts`).
- **The tests do not hang on the clock.** `nowMinute()` starts its one-minute timer on first read.
- **Never mutate in the smoke test.** It lists and counts only.
- **Missing Intl pieces** (`intl.ts`). NSH's QuickJS has `Intl` with `DateTimeFormat`,
  `NumberFormat`, `RelativeTimeFormat` and `ListFormat`, but no `Segmenter`, `Collator` or
  `PluralRules`.
 - **Segmenter.** `protocol/session-notification.ts` builds an `Intl.Segmenter` when it loads, so
    importing it directly throws ("not a function"). Core installs a fallback `Intl.Segmenter`
    (UAX #29 graphemes for marks, emoji/ZWJ, flags and jamo, plus words and sentences) when the
    engine has none. `notifications.ts` imports `intl.ts` first and declares the shared
    functions instead of re-exporting them: the dev bundle (`nsh dev`, `nsh run`) resolves an
    import through a re-exporting module to its source module, which skips that module's
    `import "./intl"`. `App.tsx` also imports `intl.ts` first, as an extra guard for the entry.
  - **The rest.** No other protocol module core imports touches the missing pieces: `localeCompare`
    in `search/text-match.ts` ties and `problem-log.ts` runs but ignores locale, and sorts use
    `compareText`.
- **Archive** (sidebar/archive.ts). Once `loadArchived()` has run, `sync()` reads the archive
  together with the catalog, and `archive` / `unarchive` read it again. Before this, a session
  archived since the last read left the catalog without appearing in the archive, and History lost
  its row (History's `refreshStore` worked around it).
  - **Local recovery.** `archive` sends `scope: "local"` for a local inspection.

## Incomplete or simplified

- **Problem reporting is partial.** The recorder and outbox are implemented (Problem reporting).
 - There is no support for client waits, wait hosts, connect attempts, resume incidents, the stall watchdog, runtime and network diagnostics, global error capture, dev error channels, the desktop handoff or request timing.
  - Not wired: `createClientFaultDiagnostics` (core's connection reports no client fault).
  - Storage: the outbox's Storage step reads then writes, which is not atomic across windows. It
    has no synchronous write, so there is no `recordSync`, as in the web build.
  - `forgetHosts` waits until every host has a known serverId.
  - Delivery is unverified live (`daemon.logs.report` ran only against a stub `send`).
- **Pool-resume reads don't retry.** A failed read stays `error` until an event, a reconnect or `refresh()`; a busy or failed read is not retried after a quiet interval with backoff.
  Automations created or deleted elsewhere (ext's Automations) don't re-read it: call
  `poolResume(id).refresh()`.
- **SSH hosts are hidden.** A saved row with `ssh` is kept out of `entries()` and written back
  unchanged; adding the same daemon directly retires it and keeps its label and color.
- **Leases and icon import are unverified live.** The lease refusal ran only against the fake and
  a stub transport; `importProjectIconFromUrl` only against a stub fetch.

- **Placement holds.**
  - Implemented: rows are hidden while a host connects or before its first snapshot.
 - There are no timed holds for just-created and just-moved projects.
- **In-flight text reconciliation follows the app's held text, as a page lands and live after it.**
 - The timeline holds what it received of each in-flight text and reasoning part: whole when seen
    from its start (or its ended event), else a tail (after a reset, a chat opened mid-part). A reset
    clears it; a resume continues it (`session-timeline.ts` `hold`, `stores/inflight-text.ts`).
  - As a page lands, each part it holds takes `heldTextOnPage` (`stores/inflight-text.ts`): a whole
    part the held text when the page's is a shorter start of it (repeats can't fool it); a tail
    nothing when the page holds it anywhere (tested first, so "I like the cat" with "the " isn't
    doubled), else the tail after the longest start of it the page ends with, all of it on a page
    that reads "" (reasoning, or text before OpenCode 2.4.5). Events buffered during the read for a
    part the page holds are not applied again; its ended event is (`restoreHeld`, `pageIncludes`).
    Known limit: a tail "go go" on a page "go " built before both shows "go go" until the part ends.
  - Live events go through `route` (`route`/`lacking`), since a page
    can be ahead of the stream: a start of a part the message already holds is dropped (a start
    without an ordinal is placed after the parts the stream started, `streamAt`); an event for a part
    the reducer no longer streams into is dropped; a delta adds only what the part lacks, so deltas a
    page already shows only advance the held text until it catches up.
  - A whole part whose text differs from the held text (neither starts the other) drops live deltas until
    the part ends.
  - Tool input deltas for messages already in that page are skipped, and their `*.ended` restores
    the full input. Compaction deltas name no message, so they apply on top of the page, as before.
- **The local pid's liveness is not checked.** The `process` capability doesn't grant signals, so a
  stale pid file is caught by the connect failing, not up front.
- **Question audience reads are simpler.** One read per change of a session's parent-routable
  questions, with a 3 s timeout. There is no shared layer that refcounts observers and retries.
- **`downloadToken`, `createDirectory` and `deleteEntry` are unverified live**, because the smoke test stays
  read-only. `list`, `read`, `find` and `watch` were checked live.
- **Host callouts map from core's phases.** `syncing` reads `loading`, `disconnected` reads
  `connecting`, and `error` keeps the failed read's own error for its code. The app's per-session
  "open session failed" case has no HostStore equivalent (a timeline reports its own error).
- **Hide, restore, unread and the callouts are unverified live.** The smoke test stays read-only, so
  `projects.hide`, `annotations.apply` and `retryEvents` ran only against the fake. Live, it read
  `avail=ready`, `mismatch=no` and the Usage row.
- **Row tests are partial.** The row tests here cover row kinds, tool details and status, attachments,
  caching and the live head. There are no tests for media sizing, schedule automation, or
  execute/delegation cards, so those paths have no tests of their own.
- **The composer's writes and the Add project actions are unverified live.** The smoke test stays
  read-only, so these ran only against the fake: `uploadFile`, `runCommand`, inbox delivery and
  cancel, `setPermissions`, `createProjectDirectory`, `generate`, and `openProject`'s restore.
  Live, it read the commands (4) and skills (12), and checked `fs.find`, a parent-scoped folder
  search and `folders.resolve`.
- **Home-wide folder search came back empty live.** Queries such as `code`, `coding` and `docs`
  returned 0 rows with no error. Parent-scoped absolute queries returned matches in 2–416 ms. The
  request is the app's own, so the daemon's home scan (2 s cap, excluded paths) is the limit.
- **Composer limits.** Browse has no nsh folder dialog. `/btw`'s `generate` ran only
  against the fake.
- **Phone connectivity is unverified on a device.** The lifecycle and network reconnects, the
  connecting window and the header socket ran headless (real NSH signals, a refused local port, a
  fake `websocket` connection), not on an iPad or Android phone against a host.
- **Message index and background work are unverified live.** The message index, Side chat's open/close, jobs, shells,
  `session.background` and the task scan ran only against the fake. They write or need a running
  turn, which the read-only smoke test avoids.
- **Side chat's stream cut has no panel scope.** The timeline doesn't know which panel shows it, so
  without `scopeSessionID` a session counts as a Side chat when its fork parent, or failing that
  any session, lists it. The app asks the panel's scope session, then the fork parent.
- **The task scan's reset.** The app drops a kept scan once per stream generation on a
  `restart`/`overflow` reset. Core's reset frame has no generation, so it drops it on each one.
- **Add host, Remove host and auth failures are unverified live.** `probeHost` was tested over a fake
  client, and the registry's upsert and removal headless. `HostConnection.authFailure` and
  `reconnect()` were not run against a daemon that refuses a password. Live, the smoke test reads
  the local entry's `serverId` and no auth failure.
- **Fork and rewind are unverified live.** They write to the daemon, so the read-only smoke test
  leaves them out. They follow @opencode/client's routes and types (`session.fork`,
  `session.revert.stage` / `commit`), and are tested against the fixture. Live, the smoke test
  checked only that a missing session reads `notFound`.
- **The local host ignores a typed address.** When Add host reaches this machine's daemon at another
  address (a Tailscale name), the local entry still connects through discovery. It does not save that address on the host.

## ext

`src/core/ext/` holds the Settings, Hosts and other screens' data, using the same calls and semantics as the app logic. Import from `src/core/ext` (barrel).

- **Shape.** Each store is shared per `HostStore` (`hostMcp(host)`, `claudePool(host)`, `hostAutomations(host)`, `hostLogs(host)`, `hostOverview(host)`, `hostProjects(host)`, `modelsSettings(host)`; `new MachineMonitor(key, routes, daemons)` per Mac). A screen `retain()`s what it shows and reads the tracked accessors. Reads are `ExtResource`s bound to the host's link and events by `HostResources`.
- **Machine (Macs, not hosts).** `listHostMachines(serverIds, daemons)` asks each connected host for
  its Macs (`machine.list`) into `machineListings()` (tracked, kept across views; `null` from a host that does not support it); `mergeMachines` (`ext/machine/machines.ts`) lists each Mac once with its routes (a host's own, or a
  host reading it over SSH). `new MachineMonitor(key, routes, daemons)` reads one Mac through the first route that
  answers (`machine.snapshot` or `machine.remote.snapshot`), that route first next time; `offline` with each
  connected route's reason; `error` keeps the last snapshot; `setRoutes` reads again from the first. Tests:
  `ext/machine/machine.test.ts`, `ext/machine/machine-store.test.ts`.
- **Machine polling.** `MachineMonitor.start({ poll })` leaves the timer to the caller: `poll(read, intervalMs)`
  runs once, `read` is `tick()`, and its returned stop runs with the monitor's. The machine feature can pass
  `(read, ms) => pollWhileAppDataActive(read, ms, { actively: true })` (src/app; core can't import it).
  `tick()` reads once with the current sort, joins a read in flight, and resolves false after an older
  daemon or a host without machine support (until `resume()` or `setSort()`). A sort change reads at
  once. Tests: `ext/machine/machine.test.ts`.
- **Plugin RPCs** go through `pluginRpc`, which copies a refusal's `data.code` into `ApiError.code` (`stale_revision`, `stale_rev`, `revision_conflict`). `OpenCodeApi.rpc` turns an older plugin's unknown-method refusal into `UnsupportedPluginMethodError` and remembers the method per host connection until reconnect.
- **Daemon calls** go through `extDaemon(host)`: the live `daemonClient()` or a fake set with `setExtDaemon`.
- **Fixtures.** `withExtFixtures(core)` (`ext/fixtures`) adds the ext routes to each fixture host's `FakeTransport` through `addRpcHandler` / `addRoute` (no patched `call`) and registers a `FakeExtDaemon`.
- **Tests.** Headless: `nsh test src/core/ext/<file>.test.ts`. Live, read-only: `nsh test --target macos src/core/ext/smoke/ext-smoke.test.tsx` (skips when the daemon is down).
- **Gaps:**
 - There is no project icon upload or URL import (`submitEdit` takes `acquireIcon`).
  - A run time in a zone NSH's Intl doesn't carry (`nsh.json` has no `timeZones`) shows the ISO instant.
 - There is no problem reporting or outbox.
 - The installed daemon refuses cc-proxy, so the Claude pool reads `unsupported` live.
