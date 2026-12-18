# Permissions

Keep Hoorse connection authority separate from OpenCode's execution permissions. The daemon
checks the surface an app may call. OpenCode checks what a session or tool may do.

## Hoorse authority

Direct password or local-credential admission grants owner authority. With no configured
password, admission also grants owner authority. A client's `hello.sessionPermissions` can
only narrow it. The daemon has no persisted per-agent principal store.

Changing permissions revokes existing demand; a client must subscribe again.

The permissions are `daemon.read`, `daemon.manage`, `session.read`, `session.write`,
`session.manage`, `files.read`, `files.write` and `automation.manage`.
`packages/server/src/server/authorization/operation-permissions.ts` defines the outer RPC permission map.
`daemon.read` covers Machine data, safe config and catalogs, accounts and usage, and problem-log
reads and reports. Native login, OpenCode quit/restart and problem deletion use `daemon.manage`.
`session.read` covers forms, permissions, projects, automations and edges; `session.write` covers
forks, archiving, annotations and MCP folder choices. Session deletion, execution-permission
changes and project/worktree mutations require `session.manage`. File and VCS reads use
`files.read`; file writes and Git actions use `files.write`. Creating or removing a worktree needs both
`session.manage` and `files.write` ([worktrees](opencode.md#worktrees)).

Pausing, resuming or deleting an Automation requires `automation.manage`; creating or editing one
through the daemon also requires `session.write`, since either can set the action a session's authority runs. For a native shell action, OpenCode authorizes the stored
command once against the session's Agent and permission overrides. Scheduled shell runs do not
recheck that approval; pause or delete the Automation to prevent future runs.

Each write surface can lead to code execution. These names do not isolate one process running
as your OS user from another. Missing authority denies an operation. Native routes and plugin
calls require every permission listed in the bridge registry.

The OpenCode bridge checks its own native route table and UI plugin-method registry, including
outbound delivery; `opencode.*` being unclassified at the outer map does not grant access. See
[OpenCode tunnel security](security.md#opencode-tunnel).

## Connected clients

Settings → Host → Devices shows a live list of the host's client connections
(`daemon.clients.subscribe.request`, `daemon.read`). Whoever holds `daemon.read` therefore sees which
of your devices are connected, through which kind of route (local, LAN, Tailscale or a tunnel, so
whether a device is home or away) and since when. A connection the daemon holds for its client to
come back stays listed as disconnected. CLI and MCP connections, such as `hoorse` commands and
the desktop app's quit check, share one row. A one-off check, such as Add backup address, says so
in hello (`check`) and stays unlisted only while it sends nothing beyond hello and ping (hello's
reply carries `server_info`). Its first other message, a heartbeat, request or subscribe, lists it
like any client, so `check` can't hide a client that does work. Loopback connections read as
local; an encrypted route arriving from loopback reads as a tunnel.

The list shows what each client says about itself; it is no access audit. Its name, platform and OS
version come from hello's `clientInfo` (the label its problem reports use), and its kind from
`clientType`; any admitted client can claim any of them, `cli` included. The daemon strips hidden
and control characters from those labels and the app version (`plainLabel` in
`packages/protocol/src/hidden-characters.ts`). The app puts the daemon's `current` connection in its
own This device section and every other client under Other clients by its own label, so a
lookalike name can't pass for this device. The desktop app sends its Mac's name and a phone its
model this way to every saved host; those are your own hosts.

An entry carries those labels, the app version, the route kind and the daemon's opaque ID for the
connection. It never carries a password, token, client ID or network address: a client ID
reattaches to the daemon's state for that client after admission, and the page needs only the kind
of route. The daemon sends at most 1,024 entries, with the caller and live connections first. See
`packages/server/src/server/connected-clients/index.ts`.

## Tool authority

Delegation uses the trusted OpenCode tool context and native ancestry. The model cannot name its caller or gain authority through copied metadata.
`subagent_send` may answer pending question forms only when they are not human-only. It cannot
approve a permission request. See [src/delegation/forms.ts](../packages/oc-plugin/src/delegation/forms.ts).

Native execution policy stays in OpenCode's Agents, permissions and config. Do not recreate
credentialed agent MCP endpoints or execution-policy translation in the Hoorse daemon.
The composer sends native permission rules; changing them requires `session.manage` in
addition to `session.write`. Configure Agents through [OpenCode](opencode.md#agents).

Full access is the default for new sessions and for Agents without permission rules. The Mode menu offers Ask
and Full access. A session ruleset that is unset or empty resolves
to Full access, and Ask or custom rules are kept. The saved new-session choices are the Agent,
model and thinking level, never the Mode: Ask picked for one session stays with that session, and
every new session starts at Full access. Sending a prompt
applies that Full access to a session that has no rules while its Agent has none either. Existing
Agent edits do not pin inherited permissions when changing an unrelated field.

Set the host's top-level OpenCode `permissions` to
`[{ "action": "*", "resource": "*", "effect": "allow" }]`. Global rules follow built-in
defaults for every Agent, including built-ins and future Agents. Per-Agent rules follow global
rules; session rules follow Agent rules. The last matching rule wins. An empty ruleset adds
no overrides. This host setting also covers sessions created from the OpenCode CLI.

Local children inherit their parent's session overrides. An inherited
allow-all therefore overrides even an explicit Agent deny: an isolated native child with
`shell: deny` still ran shell. Keep the plugin's user-approved safety exception:
clear only the single inherited allow-all before the child's first prompt, so its Agent
rules apply. Other parent rules still inherit; continuing a child preserves its saved choice.
hoorse-oc-plugin's (oc-plugin) `packages/oc-plugin/src/delegation/policy.e2e.test.ts` checks both native precedence and the exception.
