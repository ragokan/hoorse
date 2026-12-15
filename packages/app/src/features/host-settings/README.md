# host-settings

Settings › Host pages (Projects, Models, MCP servers, Devices) and the device page Logs, filled into the settings frame's default pages (`fillSettingsPage`). Saved hosts › Host (`DeviceHostPage` in `../hosts`) handles status, appearance, OpenCode, daemon restart and removal; `host`, `connections` and `accounts` all open it. Shortcuts is the settings feature's. The sidebar entries, including the Devices icon, are src/app's (`settings/pages.ts`).

```ts
import { registerHostSettingsFeature } from "./features/host-settings";
registerHostSettingsFeature(); // after registerSettingsFeature(); returns a remover
```

Pages read core-owned state and retain the resources they display while mounted (`retainWhileMounted`). `SettingsWriteScope` gates MCP writes on a connected OpenCode at a supported version and no transport version mismatch (`host.versionMismatch()`); the banner explains a block. Callers must enforce this gate; the store does not.

## Host status and restart

- The badge follows `host.activeConnection()`: Local for a socket, the address for TCP, and `via backup <address>` on a backup, omitting default ports. Keep it `muted` while connecting: a host that hasn't answered may be asleep, not broken.
- OpenCode status and version come from `hostOverview(host).opencode`. Hoorse displays the external service and leaves service control to OpenCode. Daemon restart remains available.
- Daemon restart is one action, with no separate terminal-closing option. The app reconnects automatically.

## Rules

- Projects, each provider's models and each host's problems are Lists (`viewport="parent"`) that reuse cells. Keep per-row state (a project's removing and editing, an open problem) keyed by id.
- Projects ignores a route's `projectId` and opens the list. The row pencil opens the Name and Icon popup (`ProjectEditSheet`). Truncate paths from the start so the folder tail stays visible.
- Remove hides the project (`host.hideProject(id)`) and reconciles the hidden list (`refreshHiddenProjects` when a reread is needed); files, sessions and worktrees stay. Opening the folder from the sidebar or Add project restores it (`unhideProject`), not from the Projects list.
- Projects waits for the resolved `host.controlFolder()` and excludes it and hidden projects. The error banner prefers `host.projectsError()`, falling back to the link error while disconnected; Retry calls `host.retryProjects()`.
- Core validates and imports project icons (`validateProjectIcon`, `importProjectIconFromUrl`): PNG, JPEG, GIF, WebP or ICO, square, up to 1024 × 1024 and 512 KB. Icon URLs must be HTTP(S) without credentials.
- To open MCP servers on a project, pass `directory` in `navigate` (`?directory=`). MCP uses the settings resource's control folder as is. It shows declarations and folder controls, with a default toggle but no add/edit form.
- Logs show only the host's own daemon log.
- Devices lists clients live and explains when offline or missing `daemon.read`. This device comes first; CLI and MCP are folded into one row under Other clients. Expand a row for permissions, device, connection and connected time; dropped clients show as waiting to reconnect.
- Use `formatDateTime` for problem context times rather than relying on `toLocaleString` in QuickJS.

## Phones

The Edit project form uses `md` fields on compact layouts. On phones a `Select` uses its `title` as the sheet title.

## Verification

From `packages/app`:

```sh
nsh check
nsh build src/features/host-settings/dev/Entry.tsx -o .nsh/host-settings-out
nsh test src/features/host-settings/dev/host-settings.test.tsx
```

For manual fixtures, see `dev/Entry.tsx`: `@hoorse:dev/host-settings-route`, `@hoorse:dev/host-settings-service` (`stopped`, `external`, `version-error`), and `@hoorse:dev/host-settings-clients` (`list`). Fixture and web runs do not verify AppKit or a live daemon.

