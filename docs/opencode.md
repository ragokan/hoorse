# OpenCode

Use the machine's installed OpenCode V2. Hoorse never installs, bundles, pins or upgrades its
runtime. Hoorse discovers an already running OpenCode service.

## Version rule

The tested version is declared in [the version contract](../packages/protocol/src/opencode-version.ts).
The `@opencode/*` npm packages use that exact version. Raising it requires a reviewed plugin
commit and a Hoorse pin bump together, and validating the new binary and exact SDK dependencies;
the root snapshot check compares the plugin's copied version contract with its Hoorse source.

| Running version                    | Hoorse behavior                                                       |
| ---------------------------------- | --------------------------------------------------------------------- |
| Older than tested, or unrecognized | Reads/events remain available; mutations fail with `version_mismatch` |
| Tested                             | Normal access                                                         |
| Newer                              | Access continues with a warning in Settings and the problem log       |

The daemon owns version diagnostics. Recheck after service replacement; a cached version must
not authorize writes to a different process. The plugin refuses subagents below the tested
version, including native TUI calls, completion wakes and archive cleanup. Upgrade daemon,
plugin and OpenCode together in the [native upgrade order](../UPDATE.md#upgrade-opencode). Do not
run an upgrade as a repair step.

On a bump, recheck these native contracts (the harness checks them in `test-utils/opencode.test.ts`):

- `session.list` honors a 1000-row limit and does not return short pages before the end; catalog
  recovery relies on it. Native catalog cursors can name an empty next page after the final short
  page, so a cursor alone does not prove more rows exist.
- Terminal assistant/tool immutability and rewind/import timestamps: the todo reader reuses
  completed scans under that contract. A legacy replay-only content replacement must not become a
  live edit without a new invalidation witness.

### Native updates

OpenCode's global `update` policy defaults to `"notify"`; `"auto"` lets the native CLI/TUI install
updates and `"disable"` suppresses automatic checks. The TUI checks when it opens and then every
ten minutes. A `serve --service` that launchd launched does not run that updater.
Updating the executable on disk does not change the already running PID; restart the service
(`launchctl kickstart -k`) to run the new binary. Native TUI/Mini and Desktop can elect or replace
the shared service when their version policy requires it, so keep native clients and the plist's
binary on the approved release; after an unexpected replacement compare authenticated
`/api/info` with that binary before doing anything else.
An updater setting does not pin the service or disable explicit `upgrade`.
Native plugin auto-update is separate: floating package ranges, `@latest`, and Git branches
can update live. Hoorse's absolute local checkout is not a floating package. Change it only
through the [matched rollout](../UPDATE.md#plugin-checkout).

## Service hosting

A host runs OpenCode's shared service as a plain launchd agent (a label you choose, in the user's
GUI session) in `external` mode with the `native` password source, and Hoorse only connects to it
through the running registration. A laptop that
sleeps with its lid closed is unreachable: shared hosting does not keep it awake.

The shared service listens on loopback only, on 49374 unless its `service.json` sets a port. The
daemon follows the running registration if its port changes. Never bind a wildcard or a public
interface, and do not displace an unrelated listener. Tests keep ephemeral ports except for the
authorized isolated default probe.

To reach the service from the native OpenCode app on another device, expose the loopback service to
your tailnet with `tailscale serve --bg --tcp 49374 tcp://127.0.0.1:49374`. OpenCode keeps its
loopback binding and its API still requires the service password; Tailscale persists the mapping
across reboots, so no LaunchAgent is involved. Check it with `tailscale serve status` and remove it
with `tailscale serve --tcp=49374 off`. Hoorse clients keep using the daemon on 3737.

OpenCode leaves remote access enabled by default. Since 2.6.0 it issues and accepts no
`opencode_session` cookies: a browser pairs through `/#pair=<code>`, and a paired client sends its token as
Basic auth under the `opencode` username. If managed policy denies `experimental.server.pair` for `*`,
OpenCode refuses pairing, paired tokens, non-loopback peers, and its own remote tunnel. Loopback requests using the service password still work, including
the Hoorse daemon and a password-authenticated client through the existing TCP mapping. A paired
native client is refused even through that mapping.

### Persistent shared service

A persistent host runs `/absolute/opencode serve --service` from a launchd agent with `RunAtLoad`
and `KeepAlive`. UPDATE.md holds [the plist](../UPDATE.md#opencode-as-a-plain-launchd-service).
No Hoorse process supervises it: the daemon observes it in external mode with
`passwordSource: "native"`. OpenCode's `service start|restart|status|stop|get|set|unset` commands
do not install an OS service.

Keep native launch settings in `$XDG_CONFIG_HOME/opencode/service.json`, mode 0600: loopback
`hostname` (or omit it), the existing stable `password`, and no `port` override (49374 also works).
Do not set `disabled`.
`--service` reads that password rather than `OPENCODE_PASSWORD`. Its registration at
`$XDG_STATE_HOME/opencode/service.json` contains the actual URL, password, PID, version and instance
ID. Never copy a registration between hosts or restore an old registration during rollback.

The TUI, CLI API client and OpenCode Desktop discover that registration and reuse the healthy
compatible server; native client compatibility and the daemon's version gate still apply. With
`KeepAlive`, launchd starts the service again whenever it exits, including after
`opencode service stop` or `opencode service set|unset`. To keep it down, `launchctl bootout` the
agent. To restart it, or to run a replaced binary, use
`launchctl kickstart -k gui/$UID/<label>`: that ends running turns.
If a TUI or Desktop already holds the port, the agent's `serve --service` never kills or replaces
that server (probed with 2.4.4). Against a healthy registered server it exits 0 at once, so
`KeepAlive` respawns it every `ThrottleInterval` until that server exits; against a registered
server that does not answer it exits 1 ("port … already in use by PID …"); beside an unregistered
plain `serve` it stays running and idle. Let the agent start at login, before any native client.

The service needs the same HOME, all four XDG roots and `OPENCODE_DB` as the user's local clients,
in the plist's `EnvironmentVariables`; launchd passes nothing else. Supply a reviewed PATH with
OpenCode, Bun, Claude Code, cc-proxy and language servers; include `~/.local/bin`,
`~/.opencode/bin`, `~/.bun/bin`, `~/.cargo/bin`, Homebrew on macOS and the host's installed tool
paths. Set `OPENCODE_CLAUDE_PATH` and `OPENCODE_IMPROVED_CC_PROXY_PATH` to absolute installed
executables when PATH is insufficient. Never put a credential in the plist. cc-proxy runs inside
the OpenCode `serve` process after a Location activates, with no separate helper service. Follow
[Claude ownership](accounts.md#claude-launch); run the service in the user's GUI session (`gui/<uid>`) for login-Keychain access.

Set an installed UTF-8 locale (`LANG=en_US.UTF-8`), including any LC_* overrides: an unavailable
UTF-8-named locale silently becomes ASCII and breaks terminal input. Native `service.json`
environment overrides also apply: audit them privately before launch.

Host Settings shows the version and health from OpenCode. Quit Hoorse or restart its daemon
without interrupting OpenCode or its turns. To restart OpenCode on the Mac, use
`opencode service restart`; this interrupts turns. Follow the
[deployment gate](../UPDATE.md#deployment-execution) for rollout.

### Launch logs

Native hosting uses umask 077 and `OPENCODE_LOG_LEVEL=WARN`. OpenCode reads that environment
variable before `service.json`'s `env` is applied; its default is INFO. The plist sets
`Umask` 63 (0077) and the variable in `EnvironmentVariables`. Native log compaction checks hourly and trims a file over 50 MiB to roughly 25 MiB;
that is not a hard size bound between checks. New native log files and directories are 0600/0700.
Files from an earlier launch keep their modes; tighten those by hand and never chmod the whole
native data directory or home.

Compared with INFO, WARN removes routine native HTTP request/status/timing and watcher history.
Native warnings/errors remain. The environment setting applies to early CLI bootstrap too.
Hoorse's retained problems are a separate sink. Use a separately reviewed isolated INFO capture
when request-level diagnostics are needed, not an indefinite production verbosity increase.

The plist sends stdout to `/dev/null` and stderr to `~/Library/Logs/opencode-service.err.log`, so a
crash before OpenCode opens its own log files leaves a trace; at WARN that file stays small.
OpenCode writes everything else to its own log files, and the plugin reports structured problems
there.

### Fetch limit

Bun gives a process 256 in-flight fetches (`BUN_CONFIG_MAX_HTTP_REQUESTS`) and queues the rest.
Everything inside native OpenCode shares that pool: the plugin's calls to its own server, MCP
clients, model providers and the models.dev refresh. An open event stream holds its slot until it
closes. When the pool is full, every plugin RPC that reads native's own server times out while
native itself still answers, for hours. The launchd plist sets
`BUN_CONFIG_MAX_HTTP_REQUESTS=1024`; a service that a TUI or Desktop launched keeps Bun's default. The
plugin shares its event streams and reports `own_service.stalled`, so the margin hides no leak
silently. Keep the limit well below the process's file-descriptor budget so exhaustion still shows
as queueing, not `EMFILE`; Bun raises the soft `NOFILE` limit to the hard limit at startup. A
running process keeps the value it started with until its next authorized relaunch.

### Service credentials

On the shared-service hosts, set `$HOORSE_HOME/config.json`'s `opencode.service` to
`{ "mode": "external", "passwordSource": "native" }`. No URL or native password belongs in that
dotfiles-managed config. Hoorse uses OpenCode's `Service.discover({file})` and `Service.headers(endpoint)`
against the private running registration (`$XDG_STATE_HOME/opencode/service.json`). OpenCode accepts Basic
auth only under the username `opencode`; every Hoorse caller (daemon, plugin, Trustme checks; the CLI goes through the daemon) sends
`opencode:<password>` and none uses a cookie. Native launch
settings describe a future launch, not necessarily the running endpoint or credentials. A `url`
beside `passwordSource: "native"` is ignored for discovery; with no registration at all, status
says that OpenCode at that URL needs its password. Manual external configs use their explicit URL
and password.

Native discovery accepts only a private, user-owned registration naming loopback HTTP. Missing,
unhealthy, changed or incompatible registrations mean unavailable. A proof is two file reads and an
authenticated `/api/info`, and it serves every call while the registered process runs and the
registration file keeps its inode and modification time; both are checked before each request. A failed
request, a 401 or the event stream dropping forgets it too, but not a request its own caller cancelled.
No request carries the password before the registration is proven again, a call that was already
prepared included, and a proof sends it only while the registered process runs. A call prepared before a
registration is rewritten fails once when the address or password changed; the next one uses the new
service, while the event stream stays on the old one until it drops. The default discovery
below follows the same rule. The SDK gives that `/api/info` a fixed 2 s and answers `undefined` for a timeout
and a refusal alike, so a native server blocked for longer (a host running CI) would fail new calls
at exactly 2 s while calls already in flight succeed. `discoverNative` repeats an attempt that ran
its whole window, within 8 s; a refusal answers at once and is never repeated.
The source is refused outside external mode or when mixed with an inline password. The registration
path and its ancestors must be trusted; snapshot checks are not isolation from malicious same-user
races. A deliberate native password rotation needs nothing else: Hoorse observes the changed private
source on reconnect. Do not put native settings, registrations or backups in dotfiles Git.

### Default discovery

Without an external endpoint, Hoorse follows OpenCode's shared-service registration in
`$XDG_STATE_HOME/opencode/service.json`. Start OpenCode yourself before the daemon connects.
The in-process cc-proxy follows its owning OpenCode server. See [Claude launch](accounts.md#claude-launch).

## Config and plugin

Global config is `~/.config/opencode/opencode.jsonc` (under `XDG_CONFIG_HOME` when set).
The plugin is hoorse-oc-plugin ([oc-plugin](../packages/oc-plugin/README.md)), the workspace package
`packages/oc-plugin`. It works in any OpenCode on its own and never imports Hoorse; the daemon and
the shared protocol import it, and Hoorse's tests load it from the repository. Each host keeps its
own clone of Hoorse at `~/coding/hoorse-live` (the live checkout), and `plugins[].package` is the
absolute path of `packages/oc-plugin` in it.
`scripts/opencode/config.ts` writes the entry and refuses unless the live checkout is a clean,
installed checkout of ragokan/hoorse (at the commit given, if any). It resolves the cc-proxy runtime
exports from oc-plugin, checks the installed tag against the root lockfile and requires oc-plugin's
generated validators. oc-plugin pins cc-proxy as a private dependency and its prepare script
generates the validators for both packages. There is no second plugin entry. Build the matching
[cc-proxy](../UPDATE.md#build-cc-proxy), never in the loaded checkout. Keep the user-qualified
Git HTTPS URL in the manifest:
Bun 1.4.4 routes `github:` and plain GitHub HTTPS URLs through an unauthenticated tarball fetch;
`git+https://ragokan@github.com/ragokan/cc-proxy.git#<full-sha>` uses the existing Git
credential helper. No token belongs in the manifest or lockfile.
Run `bun install --frozen-lockfile` before fixtures. oc-plugin's checks and tests run in Hoorse's
gate ([jobs](testing.md#jobs)).
The standalone app install has its own manifest, lockfile, and vendored protocol.
Installing the daemon and protocol requires access to the private dependency and runs its trusted
prepare script.
[UPDATE.md](../UPDATE.md#plugin-checkout) owns moving a host's live checkout to a new commit.

What OpenCode does with a plugin directory:

- **Load.** Nothing installs or downloads. OpenCode imports the package's `./src/entry.ts` and
  resolves dependencies from the checkout's root `node_modules` (Bun's hoisted install), so
  `bun install --frozen-lockfile` there pins them to `bun.lock`, the tree Hoorse's tests ran. The
  catalog entry reports `source` type `local` and the path, with no version: read the commit from
  the checkout.
- **One copy per process.** For every folder it opens, OpenCode evaluates the entry again with each file the
  entry reaches by a relative path; it leaves alone what the entry reaches by package name. `entry.ts` is
  one line that re-exports `hoorse-oc-plugin/src/index.ts`, so the plugin's code is evaluated once and
  only its `setup` runs per folder. All folders share the module's values: what a folder registers in one
  must go when that folder closes, without switching off another's. `src/runtime/entry.e2e.test.ts`
  closes, reloads and reconfigures one folder beside another.
- **Edits.** A running server keeps the plugin code it loaded until it restarts, whatever changes in the
  checkout. A change to `package.json`, `src/entry.ts` or `src/tui/index.ts` runs `setup` again with that code, and
  while `package.json` is missing the plugin is unloaded. It still imports cc-proxy's pool late, and starts the Claude launcher from the checkout. A server
  that starts loads whatever is on disk, and the user's OpenCode Desktop and TUI servers load the same checkout
  from the same global config. **Change the plugin only in a worktree or another clone, never in
  `~/coding/hoorse-live`.** Only the bump procedure touches that checkout, with every server that loads it stopped.
- **Hot reload while developing.** Point a development server's `plugins` at a folder of your own whose
  `package.json` has `"exports": "./index.ts"` and whose `index.ts` is
  `export { default } from "<relative path>/packages/oc-plugin/src/index.ts";`. Reached by a relative path, the
  source is watched, and an edit re-evaluates it in every open folder about 0.2 seconds later.
- **Failure.** A plugin that cannot be imported at start (for example a missing `node_modules`) is a
  `failed` catalog entry with no ID. Sessions keep working; subagents, accounts and the RPC
  namespace are gone, and the server's password variables stay in its environment. Fix the
  checkout, then restart OpenCode.

OpenAI models use native `openai` IDs; preserve the current native model filter
([Accounts](accounts.md#openai)). Put global instructions in OpenCode's
`AGENTS.md`; bundled Hoorse skills come from the plugin.

The [checked-in config template](../scripts/opencode/opencode.jsonc.in) enables native
`experimental.todo` and carries the [MCP timeouts](mcp-servers.md#applying-and-reconnecting). Released
OpenCode otherwise omits `todowrite` for every provider. Claude uses that same native tool through
its OpenCode MCP allowlist, not Claude Code's built-in TodoWrite. Explicit Agent restrictions still
apply. It also sets `media.image` to 1568 px, which replaces the plugin's
[downscaler](../packages/oc-plugin/README.md#image-budget); a host without it stores images at up to
2000 px. The template does not select Agents and models; follow the
[nested config merge rules](../UPDATE.md#opencode-provisioning) to preserve server definitions.
Automations and MCP event support need no experimental flags; to disable Automations, set top-level
`automations: false`. Background compaction and timed-out-shell backgrounding are native defaults.
Inspect effective config against the [release setup](../UPDATE.md) after deployment.

Set model windows in native `opencode.jsonc` at `providers.<provider>.models.<model>.limit.context`.
Hosts pin every non-Claude chat model at 400000, after reading the host's live native model list; `claude-agent`
models have no entry (see the caps below). Change only non-disabled models whose known window is larger than the
pin. Keep smaller or unknown windows, including zero, and never delete their context property.
Preserve model filters, reasoning overrides and native input/output limits. Do not add compaction
buffer settings or change output-fitting rules. Automatic compaction keeps OpenCode's existing reserve rule.
The composer's context meter shows OpenCode's own reading, not a sum of Hoorse's: the prompt it measured, the
window and the compaction point (`GET /api/experimental/session/:id/context/usage`, 2.6.0 and later), so the meter
follows these windows and its details say where OpenCode compacts. See [context usage](protocol-compatibility.md#context-usage).

Context-only entries preserve input/output once catalog discovery settles.

OpenCode caps a window only where no entry sets one: since 2.6.0, every Claude model above 432k
(`claude-agent` included) gets 432,000, so automatic compaction starts near 367,200 (15% of the window kept
free), the point Anthropic's default uses for 1M models, and the OpenAI cap covers direct API keys as well as
ChatGPT sign-ins. A configured `limit.context` is applied after those caps and wins in both directions: a Claude
pin below the cap compacts earlier (400000 compacts near 340,000), and one above a model's real window raises it.
Claude models therefore get no entry, aliases included; a model with an unreported window gets 2.6.0's 1M
fallback, which the cap brings to 432,000. Keep the caps on: `"-opencode.provider.claude-context-caps"` or
`"-opencode.provider.openai-context-caps"` in `plugins` turns a cap off; the plugin adds no cap of its
own. Configure every other model or alias explicitly; inspect newly discovered models before adding an entry. The release generator does
not select models or overwrite host-specific limits. Preserve comments, mode and symlink targets,
then re-add only the edited JSONC to that host's dotfiles repository, if it keeps one. Config changes need no service
restart; confirm the effective model list and record whether they apply live or at the next Location load.

There is no provider allowlist either. Keep only the newest Terra, Luna and Sol OpenAI models;
every other served ID gets `disabled: true` under `providers.openai.models`. The ChatGPT catalog
adds and renames IDs, so new IDs reappear in the picker. Read the live
`/api/model` list on each host and disable the new ones; the change applies live.

Web search selects Exa's keyless integration and has an explicit global `websearch` allow rule.
Selection matters even when permissions already allow everything: without it, the first search
opens a provider chooser. OpenCode owns this tool on both providers, including Claude's native
OpenCode MCP bridge and delegated agents. No extra MCP server, experimental flag or API key is
needed. Agent-specific restrictions, saved session overrides such as Ask mode, and managed
policies still apply; do not bypass them in the plugin. See
[native search configuration](https://opencode.ai/docs/websearch).

Settings uses `config.read` / `config.write` for MCP servers: redacted, source-aware views, and
one revisioned edit of the global JSONC file (a server's default, or its removal). Keep comments,
file mode and symlink targets. A write answers once OpenCode has loaded it, or after 1.5 s; it
never forces a Location reload. Re-add app edits to your dotfiles
through the usual sync; never apply an older dotfiles copy over them blindly.

The plugin calls its own server's HTTP API for subagents, annotations, side chats and
pending input. It finds that server only through OpenCode's registration and confirms through
`/api/info` that the PID is its own process. A server without a registration, such as a plain
`opencode serve`, gets no subagents, accounts or other RPCs that call it back.
Plugin locks are per process while its storage is the shared database, so two servers' plugin
instances share edges and receipts but not locks.

Compose plugin areas through the single registration in
[plugin setup](../packages/oc-plugin/src/index.ts). Registering the same RPC ID twice replaces its
method map. Handler lifetime follows a Location; work that must survive unload needs the
existing process coordinators and durable receipts.

### Stored media

`experimental.media_blob` is off, and the template leaves it out. With it on, OpenCode keeps each new attachment and tool image once, in
a blob store beside its database, and message reads that ask get `media:<hash>` in place of the bytes
([wire shapes](protocol-compatibility.md#prompt-size-and-tool-images)). A page of 11 screenshots drops
from about 1 MB to 6 KB, and the app fetches an image when its row shows.

- **Turning it on:** merge the field into the host's `experimental` object ([provisioning](../UPDATE.md#opencode-provisioning)).
  A running OpenCode picks it up within seconds. Ship the app that reads refs first; an older app doesn't
  ask and keeps getting inline bytes.
- **Old chats:** what was stored before stays inline in the database and in reads. Only new media gets smaller.
- **Turning it off:** stored media stays where it is. Reads return it inline again, header or not, the media
  route still serves it, and new media is stored inline. Turned on again, the same media reads as refs.
- **Downgrading OpenCode** below 2.6 can lose stored media ([rollback](../UPDATE.md#upgrade-opencode)).

Trustme's instance writes its own config and leaves the setting off.

### Plugin code in an AOT OpenCode

An OpenCode built ahead of time with `--aot-allow-code-from-disk` runs the plugin from disk, interpreted,
on its own copy of every package the plugin imports. Nothing compiles that code ahead of time: Bun 1.5 has
no precompiled-module format, bytecode cache or native addon for code loaded at run time. A copy compiled
into the host at the plugin's own path is never used while the file is on disk (a missing file is an error,
not a fallback). Compiling the plugin into the host is the only AOT route, and it ends the live-checkout
workflow and the TUI part, and turns every plugin update into a host rebuild, so the in-process code
stays source. It costs about 110 ms of CPU once per process (a minified bundle would take 45 ms, and
could not be edited in the checkout), and the per-turn work is thin glue.

What the plugin starts as a process of its own gets an AOT binary, built by `scripts/build-binaries.ts` and
found through `src/shared/installed-binary.ts`: `claude-launcher`, with a source
fallback. The pollers and helpers it spawns that are not ours (`gh`, `git`, `ps`, `open`) stay plain child
processes.

## Background commands

The composer rail offers **Move to background** at the right end of its pill row, after
OpenCode's three-second hint delay. Keep it outside timeline rows so collapsed tool-call groups
and native detail sheets cannot hide the action; on compact layouts the chips scroll beside
it while it stays pinned at the right. Several blocking calls label it **Move all to background**.
The button and [keyboard shortcut](keyboard-shortcuts.md) call native `session.background`
through the existing session-write route. OpenCode moves all backgroundable work blocking that
session, not only the row's call. Permission approval must finish before the action appears.

Two kinds of running call block a turn and move (`model/background-command.ts`):

- A `shell` call, once its part has a `shellID` (approval is over and the process exists).
- A Code Mode `execute` script whose running part has `metadata.background: true`, which OpenCode sets when it
  runs the script as a job. That is every script under `experimental.full_codemode`, where the model has no
  `shell` tool and every long command, build, test run or `subagent_wait` is a script. Without the flag the
  script runs inline, has no such mark and cannot move, so no offer shows. The commands inside a script are not
  blocking calls of their own; moving the script moves them. The script's running part does not show a
  permission its own command waits on, so a pending permission request of the session holds the offer back
  while a script is the only candidate.

Nothing else is offered because nothing else moves: `session.background` moves jobs that block the session
(`Job.backgroundAll`), and a `subagent` call settles at once with the child running ("working in the
background"), so no subagent blocks a turn. The 2.6.0 `wait` tool pauses on background jobs that already run and
is no job itself. `background-offer.e2e.test.ts` pins the running script's shape, the move and the subagent's
immediate settle on the tested OpenCode; OpenCode's own web app reads the same `metadata.background`, and its
TUI has since 2.6.0.

OpenCode settles the tool call early so the turn can continue, while the same command keeps
running and writing its output file. The row keeps **Backgrounded** as the call's outcome.
Inspect live output, completion, exit status or Stop through the existing Background work
control. Native completion notifies and resumes the session; Hoorse adds no polling or plugin
execution mechanism.

A foreground command that exceeds its timeout continues in the background.
OpenCode notifies the agent when it finishes. A foreground timeout of zero uses the default two
minutes, and since 2.6.0 no foreground wait lasts longer than ten minutes. An explicitly backgrounded command has no timeout unless one is supplied;
**an explicit timeout on a background command stops it**. This is native agent tool behavior,
not Hoorse's output polling or Stop action.

## Cold Location activation

A Location activates its plugins on its first request and again after idle unload.
`model.default` and the other native catalog reads can answer before activation: on 2.5.1 an
empty list, then one without the config's providers (also right after a restart, when every
Location is cold). Use `GET /api/plugin` internally. Native catalog reads wait for the first
local batch; RPCs wait for their own plugin's active or failed row, not the rest of the
inventory. opencode-improved's catalog RPCs can answer before their row appears, so they make
that wait themselves, once per Location, through the plugin's own service. A failed row can leave
an older revision running, so the RPC outcome stays authoritative. Package installs or config
reloads can finish later. Refresh displayed catalogs on model/provider events rather than
treating a warm inventory as a complete catalog. Never tunnel `/api/plugin` to app clients;
raw source specs can carry secrets.

The daemon shares one bounded wait per service, folder and requested plugin, including the control
folder used by host-wide plugin RPCs and the problem log. It polls every 50 ms for the first two
seconds (a cold control Location took 0.77 s on a scratch daemon, up to 1.4 s on the live host), then every
250 ms, for at most 20 s. A caller can leave on its own deadline or cancellation; a timed-out wait
reports `location_not_ready` without sending the call. The following call gets its own deadline.
Do not retry plugin RPCs on `rpc.unavailable`: a Location can close after a mutation began.

The control folder's wait starts when a socket opens, not at the app's first host-wide RPC
(`OpenCodeBridge.warmControlFolder`, called from the socket's `open`), so it runs beside the
encrypted handshake and the hello: the first reads that wait on it then find it done or nearly
so. The start needs no admission, because it is the same shared wait with its bound, at most
one start every five seconds however many sockets open, and it reports nothing.

The bridge e2e and `test-utils/opencode-activation.ts` exercise this on isolated OpenCode with
local plugins. Reproduce slow activation with delayed plugin setup, not with CPU burners.

## Worktrees

OpenCode owns worktrees: its project start command and its worktree folder setting (`worktree.directory`).
Hoorse adds no settings of its own and does not edit or approve OpenCode's. The tunnel forwards
`worktree.list` and `worktree.refresh` (`session.read`, `session.manage`), and `worktree.remove`,
which needs `session.manage` and `files.write` because it deletes a folder. It forwards no
`worktree.create`: agents create worktrees through OpenCode itself. A daemon from before 0.1.3 refuses
the remove as `not_allowed`; the app says to update Hoorse on the host. See
[New sessions](agent-lifecycle.md#new-sessions).

## Agents

Modes are OpenCode's built-in primary agents, build and plan. The model picker lists the other
Agents and does not list a mode, so the app has no per-session switch
between build and plan. `mode: primary` does not make a mode: an Agent defined in config without
a mode is primary too, and the picker must keep listing it.

The app creates and edits no Agent and sets no default mode, model or thinking level: define
Agents and those defaults in OpenCode's config. The model choices are the host's
enabled catalog; the value is `provider/model`, with `#variant` for a level. A config entry that
overrides build or plan stays out of the picker's Agents.

The app has no Automatic choice for permission mode, thinking level, the default mode or the
default model. An unset or empty value resolves where it is read: permissions and thinking in
`resolvePermissions`, `resolveEffort` and `resolveModelChoice`, the default mode to build, and the
default model to the saved one, else the one OpenCode reports (`model.default`), else the first
catalog model in provider then model order.

A new session also replaces a saved or Agent-configured model the host's catalog does not enable
(`resolveAvailableModel`). The form shows that model and
creation re-checks it against the host's current catalog. The saved choice stays as it was until
Create saves it or the user picks. An existing session keeps its own model.

The saved or copied Agent is checked the same way. Once the form has read the host's Agent list,
an Agent that list no longer has (removed from OpenCode's config, or absent from the chosen project) is
dropped and the session is created without one. Only a missing Agent is dropped: one the picker
hides still counts. Keeping the removed name would fail every send with `Agent not found`.

The app applies what it shows. A new session is created with the resolved level. A prompt for an
existing session first applies the level and Full access the composer shows, through the same
`session.switchModel` and `session.update` a menu change uses. An Agent's own rules always win: Full access is
applied only when neither the session nor its Agent has any. OpenCode merges its built-in defaults
into every Agent's rules, so in practice the Agent has some and the composer shows what they add up
to. Display and send share the loaded catalogs. If a missing catalog cannot be read within 1.5 s,
send applies the controls already known and leaves unknown native choices unchanged. Resolve the
selected Agent's permissions and model from the full catalog, including hidden and subagent entries;
filter only the picker choices. Keep Unknown when the catalog is unavailable or no longer contains
the selected Agent. Configure automation execution on the [creating session](forms.md#automations). The app edits an
automation through OpenCode's own `automation.update`; it keeps no copy of one.

The plugin keeps a host policy (an appended system prompt and the Hoorse-tools switch) in its own
storage. Hoorse does not show or edit it; a saved non-default value keeps applying.

General and Explore are OpenCode's native subagents. Subagent pickers include them without
model-pinned presets. Their config and Markdown definitions keep their normal provenance and
editability rules. Native `disabled: true` controls availability.
See the [plugin model contract](../packages/oc-plugin/README.md) for
inherited, configured and caller-provided models.

Keep the native config-command plugin disabled (`-opencode.config.command`) so authored
commands cannot open another subagent path. `experimental.subagent_depth` sets the nesting depth;
since 2.6.0 the native default is 2 and General may delegate too, so a host that wants one level sets 1.
OpenCode reads it from the last config document that has an `experimental` block, and one without the key
puts the limit back to 2, so set it in every document that has that block.
Feature flags in the block differ since 2.7.0: each comes from the last document that sets that key.
Local sessions also get native `opencode.session.create` and `opencode.session.prompt` with no flag
(`experimental.session_tools` is deprecated); they are separate from the plugin's
[peer messages](agent-lifecycle.md#peer-messages), which keep their authorization and reply limits. Both come from
the native plugin `opencode.tool.cross-session` and skip those limits, so hosts disable it with
`-opencode.tool.cross-session` in `plugins` and agents use `peer_send` and `peer_status` (2.5.1 ignores the entry).
That entry does not cover code mode's `fetch`: since 2.7.0 it takes `opencode:///api/...` addresses, session create,
prompt and delete among them, under the `opencode_api` permission, which a `*` allow rule grants. Deny
`opencode_api` where agents must not reach other sessions. Agent definitions do not bypass OpenCode permissions. See [catalog policy](../packages/oc-plugin/src/delegation-catalog/register.ts)
and [delegation](agent-lifecycle.md#delegation).
