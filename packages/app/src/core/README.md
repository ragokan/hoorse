# src/core: the data layer

Everything the app needs to talk to Hoorse daemons, with no UI. Import from the barrel, `src/core`. The screens'
stores (`src/core/ext`: Settings, Machine, Logs, MCP, Automations, Usage) and the fixtures (`src/core/fixtures`) have
barrels of their own.

`createCore()` makes one `Core` for the app's lifetime (App.tsx): the saved hosts and one `HostStore` per host. A
component takes it with `useCore()` in its body, never in a handler. Method comments say what each call does; the
behavior behind them is in the docs:

| Subject | Where |
|---|---|
| Saved hosts, routes, reconnecting, offline data, app wake | [connected hosts](../../../../docs/connected-hosts.md) |
| Chat reads and live events, in-flight text, kept pages, the idle preload, chats kept live without a screen | [timeline sync](../../../../docs/timeline-sync.md) |
| Runs, delegation, archive, what a row's status means | [session lifecycle](../../../../docs/agent-lifecycle.md) and [Statuses](#statuses) |
| Side chats | [side panel](../../../../docs/side-panel.md#stored-state) |
| Discovery, native routes, limits | [client API](../../docs/client-api.md) |
| Encrypted routes' crypto, the secure store, Android backup | [native](native/README.md) |

## Reading the stores

- Every read is an accessor: call it in a JSX binding, a `computed` or an `effect` and it tracks.
- Values are immutable. A change gives a new object and everything else stays the same object, so `<Each key>` keeps
  its rows. Keep it that way in a new store: compare before you replace.
- Stores live outside components. They use plain listeners, never effects, so nothing leaks. `createSidebarModel` is
  the exception: call it in a component body, which owns its computed values.
- NSH runs a `computed` when it is created and on every write to what it reads, read or not. Work that only some
  screens need belongs in a memo that is filled when it is read (`stores/host-status.ts`).
- A shared store is held while it shows: `retain()` and call what it returns, or `openSession()` and `release()`.
- Failures are `ApiError`; show `.message`.
- Sort text with `compareText` (`collate.ts`), and import session notifications from core, never from the protocol
  (`notifications.ts` says why).

## Statuses

A session's own bucket is the first below that applies (`model/status.ts`). The sidebar lists root sessions only, so a
row shows the most urgent bucket of its subtree (`stores/host-status.ts`). Colors and icons are the interface's
(`src/ui/controls/status.tsx`).

| Bucket | When |
|---|---|
| Needs You | A pending permission or form. A question from a nested child goes to its parent agent instead, and the child reads Working. |
| Working | The host lists the session as active. |
| Usage limited | The last run failed with a Claude pool refusal, read from its last idle message once per run. |
| Failed | The last run failed and you have not looked since, or it is a nested child whose last run failed. |
| Waiting | The model is retrying, the session is idle with a running job, or it is idle over a child that still runs. |
| Ready to review | It ended after you last looked, or you marked it unread. A nested child never does: its parent owns the read state. |
| Done | You marked it at its current end, or 24 hours passed without activity. Only with a plugin that supports Done marks. |
| Unknown | The host is not connected. |

**Mark as done** needs a second rollup, quietness, which leaves out the usage warning and a child's failure: with them
in, a warning would hide that a child still works.

## Folders and projects

- Each session folder is asked for once per connection (`location.get`). Its rows wait at most five seconds for the
  answer. Rows of a folder that is gone are hidden unless they still need attention, and their children move up.
- Another spelling of a folder (a symlink, an alias) stays a folder of its own in the same project.
- A hidden project has no event. Another client's hide shows at the next full read.
- A listing answers the way it was asked: a relative path gives paths relative to the folder, an absolute one gives
  absolute paths. No folder can be watched, only a file; `files.onTreeChange` reports the watched ones that appear or go.
- A search of the whole home folder can come back empty on a busy host: the daemon stops scanning after two seconds.
- When Add host reaches this machine's own daemon by another address, the local host keeps connecting through
  discovery and that address is not saved.

## Fixtures

`createFixtureCore()` runs the real stores over fake hosts, with no daemon and no real data: `local` is online and
`buildbox` goes offline. `fixtureIds` names a session for each status and a long chat with every kind of row.

- `FakeTransport` answers the native routes and plugin calls in memory and applies the events it emits with the real
  reducer, so a second read agrees with them. It refuses what the daemon refuses, with the daemon's messages.
- Change an answer with `addRoute`, `addRpcHandler` or `failures`, and answer an error with `FakeCallError`. Don't
  patch `call`: every call has to stay in `transport.calls`.
- Start a turn with `streamTurn`. It delivers a prompt first, as a host does; without one the timeline never sees the
  turn as running.
- `withExtFixtures(core)` (`src/core/ext/fixtures`) adds the screens' stores and a fake daemon client.
- `fixtures/test-helpers.ts` has the waits and small helpers tests share.

Tests run headless, one file at a time ([testing](../../../../docs/testing.md#runners)). Each file costs about a second
of build, so add a case to the file that covers its area.