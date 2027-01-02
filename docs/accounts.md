# Accounts

Claude accounts live in [cc-proxy](https://github.com/ragokan/cc-proxy), inside hoorse-oc-plugin (oc-plugin).
Hoorse reads the Claude pool through the plugin's `ccproxy.*` RPCs. Claude Code and OpenCode own
their respective credentials; Hoorse does not select accounts. For OpenAI models see [OpenAI](#openai).
OpenDesign quota comes from oc-plugin's `opendesign.usage.get`, which the daemon caches. OpenCode Go quota comes from OpenCode's native `experimental.usage.limits` at the host's control folder, read by the app through the tunnel it already has, so no Hoorse message carries it.

## Claude pool

The Usage modal and the sidebar meter show cc-proxy's own replies. There is no native Claude account
fallback. If the proxy is not running, use `cc-proxy status` and `cc-proxy doctor` on the host.
OpenCode health alone does not prove proxy readiness after a restart. A pool read is a
control-folder plugin call, so it activates the plugin and with it the proxy.

The pool figure is the mean of one shared window over enabled accounts: 5-hour by default, or
Weekly when pinned in Usage. Disabled accounts are outside the pool. Limited accounts still count
toward the mean, so the figure turns amber when any account is ineligible and red when none is
eligible.

A source shows only where the host has it: `ccProxyRoot` in the plugin config for Claude, an
OpenCode Console workspace with a Go plan, an OpenDesign account. A proxy that never answered shows "cc-proxy not running" in Usage and no sidebar
figure. After a good read, a failed one keeps the last known quota in Usage (with the reason for
Claude and OpenDesign) and the last figure in the sidebar, marked last known for OpenCode and
OpenDesign. Claude's sidebar shows `–%` instead, never a stale number. A failed read never errors
the sidebar; with no source at all the meter is hidden.

The app reads `ccproxy.quota.get` and calls `ccproxy.accounts.check` through the OpenCode tunnel. The daemon
keeps the quota in its [usage cache](../packages/app/src/features/usage/README.md#the-daemons-usage-cache),
so a reading under 5 minutes old is not asked of OpenCode again, and a Check drops it.
oc-plugin answers both from the pool running in its own process, so neither the daemon nor
the app touches cc-proxy's API token. The plugin relays each pool event once as
`rpc.opencode-improved.ccproxy.event`, which reaches host discovery.
The plugin sends a quota event when its pool starts, so an unavailable read can refresh immediately.

The app reads while a pool figure is shown: the sidebar meter while its sidebar is shown (an open
phone drawer or an uncollapsed desktop sidebar), or the Usage modal. A pool nothing has read yet
reads once at the start, hidden or not, so the sidebar's figure is ready at its first open. While
none is shown, nothing listens for pool events and no read runs: the sidebar keeps the last reading,
and showing it reads once. While one is shown, each relayed event reads again. A down proxy sends
no event when it returns, so the app retries that read on a backoff up to a minute while a figure
is shown.

Pool reads require `daemon.read`. Check requires `daemon.manage` because it can renew credentials,
so read-only viewers cannot run a card's Refresh. A reconnect gap is the native stream's gap and
repairs from a new read. Utilization can exceed 100%; clamp a bar's fill, not its displayed number.
For slow pool reads, see [latency attribution](diagnostics-log.md#interpreting-raw-diagnostics).

Native Claude session hooks disable request retries because Claude Code owns them. The generic
rate-limit/retry-after policy does not parse cc-proxy's exit-75 stderr countdown and cannot replace
the durable pool-resume schedule.

Confirmed pool failures remain native failed executions. The plugin keeps one recovery per
stopped session through a burst of refusals and closes that session's Claude process while it
waits; the wake or your next message starts a new one. With a plugin-owned native recovery
schedule, the conversation shows its local resume time and offers Cancel; Stop deletes that
recovery before interrupting. Both actions read native inventory at entry and verify after
deletion, even when the displayed inventory is empty, because another client can change automations
without an event. A read or delete that fails does not hold Stop back: the interrupt goes out, then
Stop says the resume may still be scheduled. A window that becomes visible or focused reconciles observed inventories once,
without reconnecting the retained stream. Without a readable active recovery and known deadline,
recovery stays manual. [Notifications](notifications.md) owns failure-delivery suppression.

OpenCode cannot atomically cancel an already-starting scheduled turn or a late schedule
creation, so one automatic turn may still arrive after cancellation. The matched plugin instructs
it to do nothing after newer user input and prevents that canceled wake from re-arming; this is
not a native model/tool fence. Delete owned active recovery automations before rolling back the
plugin, because native durable automations survive the code that created them.

## Claude launch

OpenCode uses oc-plugin's thin launcher, which calls `cc-proxy run` to start Claude Code. It runs as the AOT
`claude-launcher` when the install has one built from the checkout's launcher source, else as source
([launcher binary](../packages/oc-plugin/README.md#claude-launcher-binary)).
Configure the plugin with these resolved host-local paths:

| Option              | Release configuration   |
| ------------------- | ----------------------- |
| `ccProxyRoot`       | `~/.cc-proxy`           |
| `ccProxyPath`       | `~/.local/bin/cc-proxy` |
| `ccProxyUrl`        | `http://127.0.0.1:7474` |
| `ccProxyHelperHome` | `~/.cc-proxy/helper`    |

`ccProxyRoot` enables the in-process proxy in an OpenCode `serve` process **without `--stdio`**:
the shared `serve --service` or a plain `serve`. OpenCode loads one-shot plugins in a separate
`serve --stdio --port 0` child, which does not own the proxy.
`OPENCODE_IMPROVED_CC_PROXY_OWNER=1` or `0` overrides detection for an explicit embedding;
do not export it in shell profiles. The proxy runs only in that process (no separate plugin,
child proxy process or LaunchAgent), and Hoorse.app does not manage it.

`OPENCODE_IMPROVED_CC_PROXY_OWNER=external` instead reads a pool that runs in its own process,
cc-proxy's pool host (`bun packages/oc-plugin/scripts/pool-host.ts`, installed as a LaunchAgent
in the login user's GUI context). OpenCode then starts no pool: an OpenCode restart leaves the
pool and its streams running. The plugin reads the host's control API at `ccProxyUrl` (else the
port in `config.json`) with the token in `ccProxyRoot`.

The first active Location starts one process-wide owner. Location eviction and source reload
retain it; changing its root requires an authorized OpenCode restart. Cold service discovery
does not activate a Location, so warm a folder after every restart. The launcher waits for the
authenticated local API, bounded at five seconds, without starting a service. Startup failures
log and leave offline fallback available. A second server cannot take over a bound listener;
it can use the existing API but does not keep that owner alive.

OpenCode process exit or crash closes the proxy listeners and interrupts in-flight Claude
requests. OpenCode has no public process/plugin-disable finalizer; joined shutdown belongs to the
plugin's embedding/test boundary, not production plugin disable. See
[service scopes](architecture.md#owners). Credential reads and renewal run in the OpenCode
service's `gui/501` context; verify actual service-process Keychain access.

Build the standalone CLI at the plugin's cc-proxy dependency pin so the owner and launcher use
the same version. Follow the [cc-proxy build](../UPDATE.md#build-cc-proxy).
[UPDATE.md](../UPDATE.md#opencode-provisioning) owns generating and merging the host
config. A private `HOORSE_HOME` does not change these paths or isolate native OpenCode state;
fixtures supply their own options.

Hooks attach the native session's own ID, actual parent ID and fork source. The launcher passes
those IDs to cc-proxy; the proxy owns sticky placement, spreading new sessions, quota thresholds,
authentication classification and rotation. Subagents have their own routing key. Client routing
headers are stripped before upstream requests.
Leave native Claude Agent `configDir` unset on cc-proxy hosts. Native rotation chooses a folder
before the launcher places the account, so it can point transcript lookup, fork or delete at the
wrong home. Keep the existing web search provider: choosing `claude-agent` uses a separate
query without the session's routing marker or account pin.

One-shot Claude calls (compaction, generate and title, which run without session persistence)
launch with `CLAUDE_CODE_MAX_OUTPUT_TOKENS=128000` unless the environment already sets it. Claude
Code stops a reply at 32,000 output tokens by default and a long session's summary outgrows that,
while OpenCode never asks for more than 32,000 for a model with no configured output limit. Claude
Code lowers the value to the model's own maximum. Conversation turns keep OpenCode's choice.

A proxy switch invalidates that session's marker. The next real context hook resumes under the
new home using shared transcripts; the plugin sends no continuation prompt. There are no manual
Claude account picks or bindings; `/account` explains that Claude is proxy-managed.

cc-proxy owns offline fallback; see its [launcher contract](https://github.com/ragokan/cc-proxy#use).
Startup probes and turns use the cc-proxy launcher. Do not hand-write a
`providers["claude-agent"]` model list or pin Claude windows: an entry masks cc-proxy's model IDs and context
windows. OpenCode's own Claude cap sets the window ([OpenCode](opencode.md#config-and-plugin)).

## Remote pool host

One host can run the only Claude pool and serve the others through cc-proxy's
[remote pool host](https://github.com/ragokan/cc-proxy#remote-pool-host) mode. A client host's
`~/.cc-proxy/config.json` sets `"remotePool": { "url": "http://<pool-host>:7476" }` and has no
`accounts` or `remoteListen`. Use the pool host's IP address when a client has VPN DNS off. A
client's `secrets/pool-key` (0600) holds a copy of the pool host's `secrets/remote-key`.

The pool host's `remoteListen` is
`{ "host": "<pool-host-vpn-address>", "port": 7476, "maxConcurrent": 96, "requestsPerMinute": 1200, "exposeLabels": true }`.
A Tailscale host also binds `127.0.0.1` on the same port, and each address retries its bind until it
succeeds, so the listener comes up when OpenCode starts before Tailscale. Never put `tailscale serve`
or Funnel in front of it. Another service on the pool host can keep `http://127.0.0.1:7476` and the
same key; its config accepts only loopback.

The pool runs inside the pool host's OpenCode and starts when a Location activates the plugin. A
pool host that runs no Hoorse daemon needs a launchd agent that activates the control folder at login
and every minute while nothing listens on 7474.

The clients keep the same plugin options but run nothing of cc-proxy: the plugin starts no owner
(nothing listens on 7474). Each launch goes through the launcher and `cc-proxy run`, which reads the
pool host's status and execs Claude Code. The plugin runs a relay on `127.0.0.1` inside OpenCode and
hands its address to `cc-proxy run` as `CC_PROXY_REMOTE_RELAY`; Claude's requests go through it, and
it applies the image budget and the 413 retry before they leave the Mac. When no relay answers, Claude
goes straight to the listener. The listener takes a remote client's request body up to 40 MiB. Claude
starts in the login-free `~/.cc-proxy/remote` home with a placeholder login, the pool key and its
session ID; the pool host supplies the login. The key is in Claude's environment, as it is readable in
`secrets/pool-key`. There is no fallback to a client's own logins: with the pool host unreachable a
launch fails.

On a client, Usage reads the pool host's status: opaque account IDs, the pool host's labels, and no
plan, email or active sessions. The plugin rereads that status every 30 seconds and relays a pool
event when quota changes, when the pool stops answering and when it returns, so a sidebar meter or
Usage that is shown follows without a manual read ([when the app reads](#claude-pool)). Check rereads
the pool host's status; it cannot renew a login. Manage accounts on the pool host, in its GUI
session: an SSH shell cannot read its Keychain, so run `cc-proxy account` commands there from a
one-shot LaunchAgent or a local terminal. A client's `cc-proxy doctor` checks the pool key and the
pool host's answer instead of local accounts.

Every client shares the listener's 96 concurrent requests and 1200 per minute. Over that, Claude Code
retries the 503 or 429. Any restart of the pool host's OpenCode closes the listener and interrupts
Claude turns on every client, and new launches fail until it returns.

## Claude homes

Use cc-proxy's CLI on each host: `cc-proxy account add`, `cc-proxy account login <id>`,
`cc-proxy account list`, `cc-proxy account check --all`, `cc-proxy doctor` and `cc-proxy status`.

New homes live under `~/.cc-proxy/homes`, and every home's `projects` links to the shared
transcripts in `~/.cc-proxy/projects`. macOS Keychain identity depends on a home's path, so never
move a home by hand, never replace the transcript tree with an empty one and never copy
credentials between hosts. Claude Code owns login, renewal and Keychain entries. Isolated macOS
credential tests need file-backed fake credentials.

## OpenAI

OpenAI models use OpenCode's native `openai` provider IDs. Hoorse has no ChatGPT sign-in, account
switching or quota reading for it: the credential is OpenCode's own, managed outside Hoorse, and
API-key authentication stays native.

## OpenDesign

The sidebar meter and the Usage modal show the host's OpenDesign 5-hour and 7-day windows as the
account API reports them. Credits are the real unit: the API returns no dollar rate, so nothing
shows dollars.

oc-plugin reads the account **control key** from `~/.amr/config.json`, which the OpenDesign
desktop app owns, and sends it only to `https://amr-api.open-design.ai`. The runtime key
(`sk-amr-…`) is never read: it has no usage endpoints. The plugin reads the file on each read and
keeps the key in memory only while the request runs. Only credits, reset times and why a read failed
leave the host. The key is not logged: a failed read answers why in `failed`, built from the plugin's
own words, never an error's message, because a transport error can quote the request it was sending.
The daemon logs it once per outage.

The reader prefers `profiles.prod` and otherwise takes the first profile whose `apiUrl` is
`https://amr-api.open-design.ai`. A profile that names any other host is skipped, and the request is
built from that constant origin, so an edited config cannot redirect the key. A host with no usable
profile, which is every machine without the desktop app, answers `null` and the app shows nothing:
no card and no error. So does a host whose reads have all failed, because the quota is `null` until
one reading has succeeded.

The app does not poll: it reads when a surface showing the card mounts and when a card's Refresh or
Usage's Refresh all runs, so a card left open keeps the figure it read. The daemon keeps the reading
in its [usage cache](../packages/app/src/features/usage/README.md#the-daemons-usage-cache): one account
API read at a time however many devices ask, a stored reading under 5 minutes old answers every read,
and a Refresh accepts one under a minute old.

When a read fails after a good one, the daemon serves the stored reading with `stale: true` and the card
marks it "Showing last known quota". The plugin marks a failed read `failed`, so the daemon never
stores it. A stored reading belongs to one control key, named by a hash of it (the daemon reads the
config for that name only, and never stores the key), so one account's windows are never shown for
another. While the config is missing the feature is hidden.

The account API is read with `GET` only. Requests carry `User-Agent: vela-cli`, as the desktop app
sends. `packages/oc-plugin/src/usage-sidebar/opendesign.ts` owns the config check and the request.
