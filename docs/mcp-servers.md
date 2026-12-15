# MCP servers

Define servers in OpenCode's `mcp.servers` config. Settings edits global definitions through
the plugin's [config writer](opencode.md#config-and-plugin); inherited definitions are read-only.
It shows secret names with keep/replace edits and omits saved credentials, query parameters
and fragments from URLs. Leaving a saved URL unchanged preserves the whole endpoint. Editing
it replaces the endpoint; use the native config file to retain private URL parts while editing.

Display names are plugin metadata. Renaming one keeps the server key and native endpoint
unchanged. The Settings revision covers both the native file and saved display names;
reload after a conflict before applying the draft again.

## Project settings

Settings calls the selector Project, but each choice targets one physical folder. Worktrees
keep separate overrides. An unset override retains the native config default. All sessions in
that folder share the choice, including TUI sessions; there are no per-session toggles.

Aliases resolve to the same realpath key, so opening a folder through a symlink cannot create
a second policy. Choices survive folder unload/reload and write nothing into the repository.
Read effective enabled state, source, allowed actions and connection status from `mcp.folder.get`;
do not reconstruct them from raw overrides. The control folder remains disabled even when a
saved override says enabled. Toggle and Use host default require the observed policy revision.
A conflicting edit is rejected; Retry reads the latest revision before submitting your choice again.
See [src/mcp/register.ts](https://github.com/ragokan/opencode-improved/blob/main/src/mcp/register.ts).

New session reads policy for the selected host and physical folder before the first message.
Until a destination is selected, there is no policy to read. Folders with no MCP servers show no pill.

The control folder is `${XDG_DATA_HOME:-~/.local/share}/opencode-improved/control`. The daemon
uses its physical path for host-wide plugin RPCs.
Every MCP server is forced off there, including through aliases; enable and reconnect are refused.
This keeps a host Settings read from starting a project's MCP processes.

The control folder is also a native project, which the app leaves out of every project list and
never offers as a new-session default. It finds that project by the physical folder:
`info.get` reports the path built from `XDG_DATA_HOME`, which can pass through a symlink, while
OpenCode keys the project by the real path. The app compares the project directory of the
reported path's native Location, which is that real path. Keep the reported spelling for
user-selected Locations.

## Applying and reconnecting

Use `mcp.folder.get`, `mcp.folder.set`, `mcp.folder.reset` and `mcp.folder.reconnect` at the target
folder. A toggle persists then reloads the participating native MCP instances. Status stays
readable during a stalled enable or reconnect. Another server's config-changing toggle in the
same folder still waits for OpenCode's serialized reload of the slow one, up to its
startup/catalog deadlines. A reconnect does not hold that native reload lock; only the same
server's toggle waits for its reconnect.
Reconnect refuses disabled servers and verifies native connected status; a native 204 alone does not
prove success.
Raw native connect/disconnect is refused through the app tunnel because it bypasses this policy.

Read status and resources through native MCP APIs and demanded folder events. One active
Location can own or share MCP connections; avoid loading neighboring folders for status. Global
definition edits report whether they applied live or await the next load. Use these APIs
instead of adding a daemon-owned session interruption or forced folder reload.

Connection status is separate from the saved enabled choice: a saved toggle does not prove the
server connected, so use the row's native error when checking a failed connection. Status
updates use native `mcp.status.changed` events, which do not reread server definitions or require polling.

Settings, New session and the session composer share the same status wording. A failed
server retains its native error details and offers Reconnect if enabled. A rejected
reconnect stays inside that server's notice instead of adding another alert. Native
session-expiry failures read Expired; an HTTP 404 alone does not prove expiry or a stopped server.

Native status carries only the flattened error text, so the app reads a remote server's
`ECONNREFUSED: Unable to connect` failure as Not running, with the endpoint's host and port,
Reconnect and the native text behind Show details. Match that wording and not the bare
`ECONNREFUSED` code: a running server can relay its own upstream's refusal. Other failures and
local commands keep the native error under Failed.

The installed config template sets startup to 15000 ms and catalog requests to 5000 ms.
Raise `mcp.servers.<name>.timeout.startup` for slow local servers launched through
`npx`, `uvx` or `docker`, especially with cold caches; override `.catalog` for slow discovery.
Native startup timeouts are not retried automatically: use Reconnect after raising the deadline.
Execution keeps OpenCode's own limit; a short discovery deadline must not cancel a long-running
tool. Native initial connections run asynchronously, but a model's first tool discovery can
allow a connecting server up to two seconds from the attempt's start. Native config reloads
and explicit reconnects can still wait for that server's startup/catalog deadlines.

Native transport warnings, SSE reconnect attempts and unsupported optional resource-template
requests remain in OpenCode's log. Hoorse does not import those lines or turn server-status
failures into repeated toasts. Transcript tool errors retain each call's native result.

## MCP events

OpenCode discovers server event capabilities without an experimental flag. The native
`list_mcp_events` tool uses the `opencode_list_mcp_events` permission. Create an event
Automation with `tools.automation.create` from a local session. The `opencode_watch_mcp_event`
permission still gates creation, subscriptions and runs for the named MCP server. Keep the Agent's
restrictions. Hoorse adds no polling worker, and subscriptions do not keep idle Locations loaded.

## Shared connections

OpenCode accepts `mcp.servers.<name>.pool: true`. Sharing requires the server to negotiate
protocol `2026-07-28`; leave `protocol` unset to allow native private fallback. A legacy server
that exits or stays silent on the discovery probe can use `mcp.servers.<name>.protocol: "legacy"`
to start with `initialize`; it cannot share connections. Verify the real server's protocol before
enabling pooling. Keep the existing disabled defaults and per-folder overrides.

A local server also needs the same resolved `cwd`, command and environment across folders.
Set a fixed absolute `cwd` only when the server's behavior does not depend on the project folder.
Remote connections share only with matching URL, headers and selected OAuth credential identity.
Turning one folder off releases its claim; other enabled folders keep the connection. Reconnect
can reuse a connection another folder still holds and does not promise a process restart.
Shared connections advertise no folder roots. A server prompt without a request owner reaches
every sharing folder; the first answer wins. Verify that behavior suits the server before pooling.

Author `pool`, `protocol` and `codemode` in the native config file. Settings preserves existing
fields on same-type edits but does not expose these options. The control folder remains disabled
and never joins the pool.
