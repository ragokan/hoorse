# hoorse-oc-plugin (oc-plugin)

OpenCode V2 plugin for delegation and accounts, in the Hoorse repository as `packages/oc-plugin`.
It works on its own in any OpenCode (TUI, Desktop or another instance) and never imports Hoorse:
dependencies run Hoorse → oc-plugin → cc-proxy, and `scripts/standalone.test.ts` and
`.oxlintrc.json` enforce it. [cc-proxy](https://github.com/ragokan/cc-proxy) supplies the Claude
subscription pool as a pinned private dependency and builds its own account and launch CLI. Do not
build it in a checkout OpenCode loads.

Requires OpenCode 2.7.0 or newer on macOS. The plugin uses the host-provided Effect 4.1.0 runtime;
load its source entry without bundling a second runtime.

**Install.** In a Hoorse checkout, run `bun install --frozen-lockfile` at the root: it installs
cc-proxy and runs this package's `prepare`. Then set an OpenCode `plugins[].package` to the
absolute path of `packages/oc-plugin`. Hoorse hosts load it from their live checkout
([plugin checkout](../../UPDATE.md#plugin-checkout)).

**Runtime identities.** oc-plugin keeps the identities of its earlier name, opencode-improved, so
installed hosts, stored data and clients keep working: the plugin and RPC ID `opencode-improved`,
`rpc.opencode-improved.*` events, session `metadata["opencode-improved"]`, the
`opencode-improved.peer` message marker, `${XDG_DATA_HOME:-~/.local/share}/opencode-improved/`
(`control`, `marks`, `btop`), the `OPENCODE_IMPROVED_*` environment variables, the
`Symbol.for("opencode-improved.…")` process-wide state and the plugin option keys. Renaming one
needs a migration.

**Checks.** `bun run typecheck`, `bun run lint` and `bun run test` here, and `bun fmt --check`
from the repository root. `bun run test [<bun test arguments>]` (`scripts/test.ts`) runs the tests
under a private home and PATH (`test-utils/private-home.ts`), with private OpenCode services and a
fake model; pass a file to run one. The cached test binary is installed by
`bun test-utils/opencode-binary.ts`.

**Validation.** ArkType Types in `src/**/*.schema.ts` check outside input: plugin storage,
`opencode.jsonc` edits, RPC requests, OpenCode's service registration, replies and events, and
cc-proxy's switch event. `ark emit` precompiles them into `aot/`, which is generated and gitignored:
Hoorse's root `prepare` runs it on every `bun install` (a no-op while the schemas and ArkType are
unchanged), and `bun run aot` forces it. With the hoisted linker, Bun runs a workspace member's own
`prepare` only on its first install, which left an updated checkout with validators for the old ArkType.
RPC answers have no schema of their own: their TypeScript type is the contract (`src/runtime/rpc.ts`), except those read
from config, accounts or the model catalog, where the schema also keeps secrets back.
Runtime code imports the validators from `#aot/…` and `ArkErrors` from `arktype/runtime`, so the plugin
never loads ArkType's parser. Run `bun install` after a checkout that changes a schema, before
OpenCode loads the checkout. `arktype.config.ts` must stay identical to
cc-proxy's, whose pool loads in the same process. `src/golden/` holds the outcomes the
hand-written parsers returned; a validator change that alters one fails `golden.test.ts`.
`.allows()` skips morphs, and with undeclared keys deleted ArkType 3.0.4 turns a narrow written
after an object's keys into one, in that object and in every Type holding it, whatever the holder
declares. A narrowed object read through `.allows()` declares its own `"+": "ignore"`; a narrow on
bare `object` before `.and()` adds keys, as `Entry` does, is unaffected; call a Type whose array
or tuple narrows. `src/arktype-allows.test.ts` covers every `.allows()` call.
Tool input OpenCode already checked against its JSON Schema, option scalars and the side-chat
and pending-form readers stay hand-written.

**CI.** Hoorse's gate (`bun scripts/ci-local.ts` at the repository root) runs this package's
typecheck and lint in its `checks` job and its tests in the `plugin-units` and `plugin-e2e` jobs,
under the same private home ([jobs](../../docs/testing.md#jobs)); GitHub CI's `plugin` job runs
them too. The gate's run records and step guardian are Hoorse's; `test-utils/ci-registry.ts` is the
process registry both use.

Private test servers, including plain/managed replacements, must use the harness's
`spawnTestProcess` guardian. Native managed services ignore stdin closure, so caller
`finally` blocks alone cannot prevent leaks after a killed test runner.

Use OpenCode's native `general` and `explore` subagents. The plugin preserves their catalog
entries, config/Markdown overrides and native `disabled: true` behavior; it supplies no
model-pinned presets or separate Agent denylist.

A new local child uses, in order, the caller's `model`, the Agent's configured
model, then its parent's current model. Unconfigured General and Explore inherit the parent.
Pass `provider/model` (optionally `#variant`) to select a chat model explicitly, or set
`agents.general.model` / `agents.explore.model` in native config for a persistent default.
Continuing the same Agent keeps the child's current model unless a model is passed; changing
Agents applies the new Agent's configured model when present. Delegation stays within one OpenCode service.
Children start in their parent's folder, including an existing worktree. Use Git or OpenCode to
create checkouts. Archive and unarchive never change a checkout; unarchive requires the original
folder to exist.

Finished children, including failed or interrupted ones, are eligible for automatic archive
after ten minutes idle, at the next pass (every two minutes); archive a child sooner with `subagent_archive`. A follow-up to an
automatically archived child revives it and runs; an explicitly archived child refuses one.
Every unarchived descendant gets its own idle window. Active native automations owned by a member
hold the tree, including delayed automatic resumes; disabled automations in one Location do not
hold others.
Pending pool admission holds the tree before its native row exists; successful recovery
also holds it until completion delivery is released. Cancelled or released intents do not hold it.
OpenCode's process gets 256 in-flight fetches from Bun (`BUN_CONFIG_MAX_HTTP_REQUESTS`) and
queues the rest. The plugin's own-service calls share that pool with MCP servers, model
providers and OpenCode's own fetches, and an open event stream holds its slot until it closes.
Every Location shares one stream to this OpenCode service (`src/runtime/event-hub.ts`).
The streams are keyed process-wide, never by a client object: a development entry gives each Location its own copy
of the plugin. With a stream per watched child, a busy host can fill the pool; until
enough holders close, no plugin RPC that reads its own server finishes, nor do OpenCode's model
catalog refresh or MCP connects. Keep any new long-lived fetch shared or bounded. Native admission
streams are bounded process-wide too: at most 32, or half the configured fetch limit if smaller,
so own-service requests keep capacity while admissions wait.

OpenCode owns the delegation depth limit
([`experimental.subagent_depth`](../../docs/opencode.md#agents)). A rejected model or
validation failure happens before any edge is recorded, and a `subagent_send` that has nothing to
deliver is refused before it revives an automatically archived child.

Manual and UI archive interrupt a running child before archiving it, and cancel the background jobs
of every member before and after its interrupt: a job left running would wake its archived session
when it ends. Cancelling a job wakes its session too, with a `cancelled` notice, and OpenCode 2.2.7
reports an interrupted child to its parent, archived or not, possibly after the parent's own
interrupt. While it stops the tree the plugin therefore ends any run that starts there at its first
step, before a model call. Once the archive is written it reads the native execution map and
interrupts any archived member it finds running, so no archived session stays marked running.
The wasted wake request itself cannot be prevented from the plugin.

Automatic archive refreshes native eligibility and recovery ownership after policy-history reads
and before native mutation. OpenCode has no conditional archive or shared native
automation-admission transaction: an automation can still arrive between the final read and write.
The guards are not atomic and promise no bound on that gap. Usage-limit automatic-resume
automations are created at failure; rescheduling during execution is followed by completion's
fresh ten-minute idle window.

`subagent` always returns immediately. OpenCode reports local child idle to its native
parent, including follow-ups and quota recovery, and wakes an idle parent. Coalesced inputs
share a report; internal tool loops add none. A `state="running"` report means background work
remains. The plugin owns local attention notices, not completion delivery or a foreground executor.
Composite wait/status still cover pending forms, native descendants, and quota-recovery holds.
Use wait/status when a group's results are needed now or for a pending question; otherwise
rely on the native report.
An automation targeting `{ subagent }` starts a native descendant (`ses_aut_…`) without a
plugin delegation edge. Its work holds subtree settlement while running; its normal completion
does not wake the parent. Completed run children can archive with an eligible delegated ancestor.

## Terminal titles

The plugin's TUI part (`./tui`, `src/tui/`) drops the `OC | ` prefix OpenCode 2.5.0 hardcodes in
session and plugin-page terminal titles: a session titled "Fix the build" shows as `Fix the build`.
It wraps the TUI renderer's `setTerminalTitle`, so OpenCode still decides when to set a title,
truncates it at 40 characters and shows plain `OpenCode` on the home screen and for untitled
sessions. OpenCode sets the first title before TUI plugins load, so on load the plugin rewrites
the current one, for a session opened with `--session` or `--continue`. It writes nothing while
`terminal.title` is `false` in `cli.json`; it reads that from the TUI's "Disable terminal title"
command label, and skips the rewrite if OpenCode renames that command.

## Usage sidebar

The TUI part adds a Usage section to the session sidebar with the figures of Hoorse's usage strip
and OpenCode Go's, each line a source and its windows. In each window column the figures start in
one column, and the `/` dividers line up after the widest figure. A percent's sign comes first
(`%17`):

```
Usage
Claude     5h %28 / 7d %73
OpenCode   5h %0  / 7d %0
OpenDesign 5h %34 / 7d %16
OpenKodo   5h %0  / 7d %28
```

- **Claude**: the cc-proxy pool's mean percent used over its enabled accounts, as Hoorse computes
  it. With accounts on one plan, that is the share of the pool's combined limit.
- **OpenCode**: the OpenCode Go plan's rolling 5-hour and weekly meters, which the TUI reads from
  OpenCode's `experimental.usage.limits`. A meter at its limit reads 100%. The monthly meter is left
  out, since a third window does not fit the sidebar's 42 columns.
- **OpenDesign**: the coding plan's 5-hour and 7-day credits, read with the control key of
  `~/.amr/config.json`, which is sent only to `amr-api.open-design.ai`.
- **OpenKodo**: the plan's 5-hour and weekly windows, read with the key in
  `~/.config/opencode-improved/openkodo-key` (the key alone; keep the file at mode 0600), which is sent
  only to `api.openkodo.ai`. Hoorse reads the same figures with `openkodo.usage.get`.

A source the host lacks has no line, and a section without lines is hidden. From 70% used a figure
shows in the theme's warning color, and above 90% in its error color. The server part answers
`usage.sidebar.get` on the `opencode-improved` RPC. OpenDesign and OpenKodo are cached for a minute and keep their
last figure through a failed read. The TUI asks for both `usage.sidebar.get` and the Go meters once a
minute, and keeps each one's last answer while the server does not reply.

The Work sections draw above OpenCode's own sidebar sections (Context, Limit, MCP, Todo) and Usage
below them: OpenCode draws a plugin's claim before or after its own, as the claim says. Context is
OpenCode's own (tokens, percent of the window, prompt-cache hit, spend and subagent spend). An older
plugin drew it when `cli.json` turned the built-in off with `-opencode.sidebar.context`; remove
that entry, or the sidebar shows no Context.

## Image budget

Screenshots pile up in a session: every request carries every image it has seen. The plugin
changes only what a model is sent; OpenCode's stored parts and blobs keep the originals.

- Each image goes at most 1568 px on the long edge, the size Claude reduces larger ones to, and an
  opaque PNG goes as JPEG quality 80 when that is smaller. A PNG with more than 5% of a 64x64
  sample below alpha 250 stays PNG. An image of more than 24 megapixels is sent as it is. This uses
  `Bun.Image`; without it images pass unchanged.
- Once a request's images pass 8 MiB of base64, or 90 images (Anthropic refuses 100), the oldest
  become a one-line note until about 4 MiB and 60 images are left. The cut is replayed from the
  whole image sequence, so the next request cuts at the same place and the prompt cache breaks only
  when the kept images pass a limit again. Images in the newest user or tool message, and the
  prompt that started the turn, stay.
- A request a Claude pool host refuses with 413 is retried once with only the newest two images,
  and the protected ones, by the transport below. A refusal of a request with no images is not
  retried.

**The cache break at a turn boundary.** The protected images are the only ones kept behind the cut.
When a new prompt starts the next turn, the previous turn's protection ends, and any of its images
that lie behind the cut become notes. That edits the prefix once, at the start of the turn, and
only when there are such images; within a turn the cut moves only as above.

Where it runs depends on who sends the request:

- Native providers: the `context`, `compaction` and `generate` hooks (`src/media/register.ts`)
  apply the downscale and the budget before a request is sent. A request the provider refuses
  anyway is OpenCode's to recover: core classifies Anthropic's `request_too_large` and
  bare 413s as payload-too-large, learns a lower inline-media bound, trims older media and retries
  (at most four attempts) before it compacts, and never calls the `retry` hook for them, so the
  plugin has no reactive retry of its own on this path.
- Claude (`claude-agent`): the hooks leave its messages alone. Claude Code keeps its own history,
  and claude-agent resumes it only while each step's history hashes the same as the last one's
  (the hash covers every byte of an image), so an image edited in a hook would restart each
  existing session that holds one, once on the deploy and once on a rollback. The downscale and the
  budget run in the transport instead (`src/media/upstream.ts`): the pool owner applies them to
  each upstream Messages request in cc-proxy's transport, remote-pool clients' included, and the
  relay below applies them on the client. The downscale is keyed by the image's SHA-256 and
  deterministic, so an image goes out the same at every step and the prompt cache holds. Images
  inside a `<conversation-checkpoint>` document, how claude-agent replays older history, are
  budgeted too. A body the transport cannot read (not JSON, compressed, or one it fails on) is sent
  exactly as it came; a failure is logged once as `media.budget_failed`. Only the bytes of the
  replaced images change, so numbers, escapes and key order in the rest of the body are the
  client's.
- A remote-pool client (`remotePool` in its cc-proxy config) runs a relay on `127.0.0.1` and an
  ephemeral port inside OpenCode (`src/accounts/claude/relay.ts`). Launches hand it to
  `cc-proxy run` as `CC_PROXY_REMOTE_RELAY`, and Claude sends every request through it. The relay
  applies the same downscale, budget and 413 retry, so a screenshot-heavy request leaves the host at
  most about 8 MiB, and passes everything else unchanged: method, path, headers with the pool key
  and session, and the pool host's status, headers and stream. Its connections time out after 255 s
  without traffic. When the relay cannot start, a warning (`cc-proxy.relay_unavailable`) is logged
  once and launches go to the pool host directly, as they also do when `cc-proxy run` finds the
  published relay not answering. A cc-proxy without the hook ignores the variable. If the relay
  stops mid-turn, that turn fails with Claude's connection error and the next launch goes direct.
- The pool host accepts uploads up to 40 MiB (cc-proxy's `remoteListen`). Each admitted request
  buffers its body, so the worst case is `maxConcurrent` × 40 MiB: 3.75 GiB at 96 concurrent
  requests, 5 GiB at the limit of 128. Size `maxConcurrent` against the host's RAM.
- `src/media/real-claude.e2e.test.ts` runs the real Claude CLI through the launcher, `cc-proxy run`
  and the relay against a fake pool host, with no login: set `OI_REAL_CLAUDE` to the binary and
  `OI_CC_PROXY_SOURCE` to a cc-proxy checkout with the relay hook. CI keeps real provider CLIs
  off its PATH, so it skips there. `src/media/claude-history.test.ts` checks the resume rule
  against a copy of claude-agent's hashing (`fixtures/claude-history.ts`, from OpenCode 2.4.5, the same through 2.6.0).

## Session alerts

OpenCode's built-in `opencode.notifications` TUI plugin plays its done, question, permission and
error sounds, and shows its system notification, for every session the shared service reports, so
every open terminal chimes for every session on the host. `src/session-attention/` is an opt-in TUI
plugin with the same events, sounds, notifications and repeat suppression that alerts only for
sessions open in that terminal: the routed session, the session behind a plugin page such as
`/diff`, open tabs, and their subagents. A terminal that has left a session stays quiet for it. The
failure toast is unchanged: OpenCode shows it for any session and offers to open it.

It is not part of `./tui`, so it loads only where `cli.json` lists it after disabling the built-in:

```json
{
  "plugins": ["-opencode.notifications", "/path/to/hoorse/packages/oc-plugin/src/session-attention"]
}
```

Without the disable directive, the open session alerts twice. It copies OpenCode's plugin, unchanged from 2.5.0 through 2.6.0.

## A local MCP server that exits

OpenCode 2.6 reconnects a local MCP server that exited, with backoff or on the next call, and the call
reaches the new process. The call the exit interrupted fails with OpenCode's "Connection closed: MCP
server process exited with code 1: <the server's stderr>". On macOS `cua-driver mcp` relays to the
CuaDriver.app daemon and exits with code 1 ("daemon control session closed; reconnect the MCP client")
whenever that daemon goes away; a new `cua-driver mcp` starts the daemon again, so a plain
`["cua-driver", "mcp"]` command needs nothing in front of it.

## Model fallback

`modelFallback` in the plugin options lists chains of interchangeable models, each in preference
order:

```json
{
  "package": "/path/to/hoorse/packages/oc-plugin",
  "options": {
    "modelFallback": {
      "chains": [
        [
          "opendesign/deepseek-v4.1-flash-eco",
          "opendesign/deepseek-v4.1-flash",
          "opencode-go/deepseek-v4.1-flash"
        ],
        ["opencode-go/muse-ember-1.1-free", "opendesign/muse-ember-1.1"]
      ],
      "cooldownSeconds": 300
    }
  }
}
```

When a request fails for a session whose model is in a chain, the plugin's `retry` hook puts that
model on cooldown, switches the session to the first other model of the chain that the catalog
offers and whose cooldown has ended, and retries at once. Any error counts: a rate limit, a quota or
OpenCode Go limit, a server error or a refused request. OpenCode's retry resolves the session's
model again, so the new model answers the same turn, and the model picker, the assistant message and
usage show the model that answered. If that model fails too, the chain goes on; once every other
model is cooling down, OpenCode's own retry policy applies. The hook only sees failures OpenCode
offers for a retry: a context overflow, which it compacts instead, does not move on, and after 10
retries in one turn OpenCode stops.

An entry can name a variant (`provider/model#high`). Otherwise the session's variant carries over
when the next model has it, such as Muse Ember's `#max` on both providers, and the next model's
default applies when it does not.

A model cools down for `cooldownSeconds` (default 300), or longer when the provider asks for a longer
wait. Cooldowns are shared by every folder's sessions and reset when OpenCode restarts. The first
prompt after the cooldown of the session's original model has ended switches the session back
before that prompt runs. A session whose model was changed by hand after the fallback keeps it. Each
switched session's original model and current fallback are kept in plugin storage, so after a
restart the next prompt switches back. Models in no chain, such as Claude, keep OpenCode's retries
and the Claude pool handling.

Switching models starts the provider's prompt cache over, and a response that failed mid-stream
continues on the next model. Invalid options are logged as `model_fallback.invalid_options` and
leave the feature off.

## Notification settlement

A session that starts a background job (shell, subagent, image or Code Mode) and ends its turn
is idle to native `session.active`: OpenCode wakes it only when the job
finishes. Settlement, `subagent_status`/`subagent_wait`
therefore count a member that owns a running job as running, exactly like an executing session, for
the root and all native descendants. This keeps a tree from being reported settled
(and Hoorse from pushing "finished") while its children are still working. OpenCode's job list is
process-wide, one `GET /api/experimental/job` answers for every Location, so it is read once per
snapshot pass and filtered by the tree's members, never per member or per Location. A session hands
its work between executing and owning a job without ever being idle (it starts a job while it
executes, and a finished job wakes it), so the read is bracketed: `session.active`, the job list,
`session.active` again, and a member is running if any of them shows it. Only a `running` job counts;
`completed`, `error` and `cancelled` do not. A whole new turn can still start a job and end between
two of those reads, so no read shows it: every member's `time.busy`/`time.idle` is read again after
the bracket, and any change since the snapshot began (a turn ran) is not settled. The automatic
archive's final guard does the same, and holds the archive. The rules:

- A job read that fails, stalls past two seconds or returns a status or row this plugin does not
  recognize makes the proof `unknown`, never settled. Running evidence (an executing session or a
  pending recovery) still wins over it, and `subagent_status` marks such a read `jobsUnavailable`.
- The UI-only `sessions.settlement` proof has a four-second local deadline. Hoorse's five-second
  attempt also covers session/ancestry reads, turn binding and plugin activation, so it can cancel
  the proof before those four seconds pass. The proof's own deadline or a session deleted during the read answers HTTP 200 with
  `running: false`, `settled: false` and the fixed `reason` `deadline` or `session_missing`; neither
  authorizes delivery. Caller cancellation stays cancellation. Unexpected failures still fail the
  RPC, including a joined read with both an expected and an unexpected failure.
- A member whose own folder is gone (a removed worktree) reads like any other: since OpenCode 2.6.5
  its session-scoped form and permission reads answer empty lists without booting its Location, as
  pending ones exist only in a live Location. The `/api/form` and `/api/permission/request` catalogs
  are Location-scoped and still refuse a missing Location. If a member's own reads still raise
  `LocationNotFoundError`, notification settlement alone retires it after fresh native execution,
  job, recovery and inbox checks prove it idle; the direct UI root, status/wait and archive/restore
  stay conservative, and a restored folder is proven normally on the next attempt. That retirement
  is one INFO count per proof root with reason `location_missing_idle`, capped at twenty roots per
  process so retirements cannot flood the log.
  Pending-input reads overlap at most three members (nine native requests) per snapshot, bounding
  cold Location startup work too; archived history remains excluded. Delayed-read fixture timings
  measure request overlap, not activation cost across many cold worktrees.
- Repeated proof deadlines, caller cancellations or unavailable local native transport spanning
  30 seconds produce one
  `settlement.proof_budget_exhausted` problem per root, at most once per twelve hours per process.
  The fixed reasons are `settlement_deadline`, `settlement_cancelled` and
  `settlement_native_unavailable`. Local connection resets, proxy 5xx/non-JSON, missing routes and
  oversized replies stay unknown, not silent successes. Its fixed guidance points to OpenCode,
  large trees, archiving finished workers or restoring missing folders.
  A normal proof reply ends the incident and records INFO recovery. A failure gap longer than
  120 seconds closes the old streak before starting a fresh grace; an abandoned root cannot spend
  a later incident's warning/quiet period. Caller cancellation includes
  Hoorse's shared attempt budget; the plugin cannot distinguish that from other caller cancellations,
  or observe a budget spent before the RPC reaches it.
- A 404 from the job route is never read as an old server. Every supported server has it: a 404 is a proxy page, a
  mis-route or a removal, and it fails closed like any unreadable list (unknown, with one
  `delegation.jobs_route_not_found` warning per process). Nothing is remembered between proofs.
  Only a client that does not expose the call at all (a test double) reads as before jobs existed.
- A job that never ends, such as a dev server, keeps its tree running. When only shell commands are
  left and the root has been idle for five minutes, the proof stays unsettled and adds `commands`,
  their count, after proving everything else quiet; Hoorse's daemon then sends the finished
  notification. Every other job kind keeps holding it, and an older daemon ignores the field.
- An archived child's orphaned job does not hold notification settlement. Status and wait can
  still report its running job.
- Automatic cleanup and archive inspection use the same running work, so a child that only waits for
  a background job is never automatically archived and an
  archive inspection lists it as `running`. A job list that cannot be read makes cleanup skip its
  pass (`JobsUnreadableError`), holds an automatic archive and leaves a manual inspection `unknown`,
  including when the route answers 404. A manual archive cancels the jobs of the sessions it archives, so confirm it only when they may be abandoned, and fails if it cannot list them.

## Same-host peer messages

Use `peer_send({ sessionID, message })` to message an existing session on the same OpenCode
service, even in a different project. It returns after native inbox admission. Steer joins the
next step of a running turn; use `delivery: "queue"` to wait for the next turn. Either wakes an
idle session unless it has a staged rewind. A staged rewind stays intact and the send reports
`pending`. The receiver sees agent-authored synthetic input, can reply with `peer_send`, and
gets no user approval, form answer, or permission from it.

Read a peer without waking it using `tools.delegation.peer_status({ sessionID })` inside
`execute`, or `delegation_peer_status` when `execute` is unavailable. Both tools need a complete
target ID in eligible text in the caller's chat, or a prior peer message from that target.
Reply rights require a matching live synthetic row in the original receiving chat. Admission
alone grants nothing. A cancellation that removes the item without delivery grants nothing.
If the final wake re-admits the item after a racing cancellation and it reaches the chat, that
actual delivery grants reply rights. IDs in a peer message don't grant access to anyone else.

Only live root-session user turns grant access from text. Native children can reply but cannot
grant themselves access from their turns. The plugin reads former quiet helpers' saved ancestry
for this rule only. Copied fork history, removed or rewound text, automations, separate input
injected by this plugin, synthetic input, attachments, tool output, and assistant text do not count.
Text a slash command you run produces **does** count, including IDs in the template or its
`!` shell expansion. Text that an installed plugin's prompt hook adds to the user turn also
counts: installed plugins are code you chose to run. This is a guard against mistakes and injected
text, not a security boundary. Session IDs are not guessable, and a shell-capable agent with
local OpenCode access can already address another session with `opencode run -s`.

You cannot send to yourself, a missing session, or an archived session. A message can use up to
16 KiB of UTF-8. Each sender has eight sends per rolling minute across targets. Each pair has
six sends total in both directions until either chat gets new eligible user text. An uncertain
admission reserves quota once. On `uncertain`, pass the returned `operationID` to
`peer_status` to check the original receipt without waking the target. `not-observed` means
neither the inbox nor live history proved delivery for a retained operation; a late write can
still land. A new send is a new operation, even when the text is identical.

The plugin indexes the last 64 send attempts per pair. Older operations still resolve while the
native inbox or live history holds their matching receipt; otherwise status reports `not-retained`.
The native receipt carries a plugin signature, so rotating the index does not revoke reply rights.
A promoted receipt counts even if the original post-admission lookup failed, provided the
receiving chat is live and not archived or in a staged rewind. The plugin keeps archive refusals
until either endpoint is deleted. If a pair accumulates 64 archive refusals, it stops accepting new
sends rather than forget a refusal. Cleanup removes expired sender quotas and deleted pairs in
bounded passes. Live pairs don't expire due to inactivity.

The plugin admits and wakes in one write. OpenCode rings the receiving session's doorbell in the
admission's own commit, keeps it muted while a rewind is staged, and rings once per ID, so a lost
reply is reconciled by reading the receipt, never by writing again. The plugin reads the target
again just before the write, and after it cancels a still-pending item if it finds the target
archived. Native archive does not share the plugin's locks, and OpenCode runs an archived session
like any other: an archive between that last read and the write can still deliver the message and
run one turn in the archived session. A detected archive race returns `archived` and never grants
reply rights for that operation.

## Work

The [Work card](../../docs/work-card.md) lists what a session needs from the user, the GitHub issues
and pull requests it works on, and its folder's repositories. The plugin owns its data in
`metadata["opencode-improved.work"]`, the agent tools that fill it, and `work.state`, which reads
the live state.

Three direct tools, not Code Mode ones, work without a terminal and refuse with a plain reason
instead of throwing:

| Tool              | Does                                                                                                                                                                                                                                                                                               |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `needs_user`      | Puts something the user really needs to read or do, or a finding that changes their plan, in the card's Attention section (`title`, optional Markdown `detail`); returns its id. It notifies no one. Never a question or progress: questions go to the `question` tool, which blocks and notifies. |
| `needs_user_done` | Resolves one by id. An unknown or already resolved id is not an error.                                                                                                                                                                                                                             |
| `edit_work_items` | Adds, updates and removes the session's issues and pull requests in one call: `add` (refs, each as text or `{ ref, parent?, watch? }`) and `remove` (refs), at most 20 of each. Answers what was added, updated, removed and refused.                                                              |

The tools are for root sessions. `work/root-only.ts` hooks `context`, `compaction` and `generate` and
removes the three from a session that has a `parentID`, so a subagent neither sees them nor can force a
call (OpenCode answers "Tool is not available for this request"); it asks its parent with the question
tool instead. It must be registered before the guidance, which reads the tools it leaves.

`edit_work_items` takes refs as `#12`, `owner/repo#12` or a GitHub issue or pull request URL, and reads each
one's kind and title through `gh`. Issues and pull requests share one list, and a `parent` may name an
item added in the same call (it links after its parent). Adding a ref that is already linked updates its
title and parent; leaving `watch` out keeps the watch and `[]` stops it. Removing a ref also removes the
links nested under it, and a ref that is not linked is skipped. One serialized write applies the whole call
(one `rev` bump), and an item that can't apply, such as an unknown ref, an unlinked parent, a parent
cycle, a watch past its limit or a full record, is refused with its reason in `refused` while the rest
goes through. Without `gh`, `add` refuses each item with "gh isn't installed on this host" (or signed in),
and `remove` still works. A record holds 50 links and 20 open needs, a title is at most 120
characters and a detail 1,000. The call as a whole is refused when it has neither `add` nor `remove`,
or more than 20 of either (the schema's `maxItems`), or when the host's watch total is full.

The record is owned like the annotations: it counts only when its `sessionID` is the session's own,
so metadata that OpenCode copies into a child or a fork reads as empty. The tools write through one
writer under the annotations lock, which keeps every other metadata key as it was. `annotations.apply`
admits one work op over RPC, `needs.resolve`, so the app and the TUI can dismiss a need. The other
ops are internal. A dismissal tells a root session: it sends one synthetic note, "The user resolved: <title>"
(`work/resolved-note.ts`, queued and waking, an automatic input), once per item; `answered: true` on the op, for an
answer the app already sent as the user's own message, sends none, and `needs_user_done` never does. The record keeps who resolved each need
(`resolved: [{ id, by: "user" | "agent" }]`, the newest 50, added when the need was open and the op resolved it): `annotations.apply` writes `user` and
`needs_user_done` writes `agent`. The field is optional and additive: an older reader ignores it, and a record an older plugin rewrites drops it.

`work.state` answers `{ sessionID }` with `gh`'s status, the session's links, and its folder's
repositories. Links are read with one `gh api graphql` request per repository, cached for a minute
for every session of the process. A link's state carries a pull request's review, merge state, failing
checks (`checks.failing`) and branches, and the Status of its GitHub Projects (v2) board item (`project`),
which needs the token's `read:project` scope: a token without it is read again once without the board and
left that way for 10 minutes ([Links](../../docs/work-card.md#links)). A work tree reports its own checkout, and the checkouts nested in it
(a clone of another repository, or a worktree of one) when it holds any: then the answer is the
folder's checkouts, the nested ones first and the tree's own last. A folder that holds checkouts is scanned (`REPO_SCAN`:
two levels, 64 repositories, hidden folders and `node_modules` skipped, cached for 5 minutes), and each
checkout's `git status` is cached for 15 seconds. Each shown checkout carries `pr` (with its checks) when the
session linked a pull request for its branch, matched as the tree's is (no `gh` read beyond the links'; absent for a
detached HEAD, a branch with no linked pull request or no GitHub remote). A nested checkout's first 8 worktrees with
work also carry `behind`, `added`, `removed` and, likewise, `pr`. A linked
worktree (its `.git` is a file pointing into another repository's `.git/worktrees`) is not a checkout:
the scan folds it into its main repository, and a main outside the scanned folder stays one row. Each
repository, and the session's own, answers `worktrees` (how many other worktrees) and `worktreeList`
(at most 16: those with uncommitted files or unpushed commits first, then the most recently used). The
list is read from the repository's `.git/worktrees` files, and one `git status` per listed worktree
(at most 48 per read) is cached for 60 seconds, and dropped at once when that worktree's `HEAD` or
index file changes (a commit, checkout, merge or stage); an edit alone shows within the minute. The
tree being read keeps the 15 second cache. A folder
without `git`, or that is not a repository, has no repositories and is not an error.

`work.search` and `work.resolve` serve the composer's `#` shortcut (see [composer triggers](../../docs/composer-triggers.md#-issues-and-pull-requests)).
Both take the session's `sessionID` (`work.search` may take an absolute `folder` of the host instead, for a New session draft that has no session yet; a relative one reads nothing), read its folder's GitHub repositories (a work tree is one, then the checkouts nested
below the folder; any other folder holds only its checkouts, scanned like `work.state`'s, keeping the checkouts
with a GitHub remote, `origin` first, cached 5 minutes) and answer
`gh: "missing"` or `"signed-out"` with nothing read when `gh` is not usable. `work.search` takes `query` (empty, digits or a
word) and answers the 30 newest open issues and pull requests that match, a typed whole number first, with `repos`,
`searched` and `failed` counts: it reads at most 24 repositories, six at a time, within 12 seconds. `work.resolve` takes up to
8 `numbers` and answers, per number, every repository that has it (`refs`) and `complete` when every repository was read
and none was skipped, so a number with one entry is that repository's alone. Each repository's 50 newest open
issues and 50 newest open pull requests are one `gh api graphql` call cached 30 seconds, and a number read on its
own is cached 60 seconds. Both are `session.read` RPCs, answered on the control folder.

A `watch` names events: a pull request takes `checks`, `review`, `comment`, `merge` and `close`, an issue
`comment` and `close`. Leaving it out on an update keeps the set, a list replaces it and `[]` stops
watching. A poller (`work/watch-poller.ts`) on the service that owns the process reads each watched
repository with one `gh api graphql` a minute and queues at most one message per item every 5 minutes
into the session that linked it; `work/watch-message.ts` is the fixed text. The record is the truth.
`work/watch/v1/` in plugin storage indexes the watched items: the writer sets an entry before the
record write, which is where the 10 per session and 100 per host limits refuse, and removes it after;
the poller only trims. A merge, a close, ten readings that find nothing, or an archived session end a
watch. A plugin older than this one rewrites the record without `watch`.

The guidance on when to call `needs_user` (only for something the user must read or do, never a question or progress) and `edit_work_items`, when to watch, and not to repeat the
items' URLs in a reply, lives in the system prompt
(`work/guidance.ts`), because an agent reads a tool
description only when it already means to call the tool. Context and compaction requests carry the
same bytes in the same place, so OpenCode's background summary keeps reading the main turn's prompt
cache; generate and title requests get none. The same hooks add the task line ("Tasks (todowrite): Keep
task items short and plain. Update regularly.") to every request that has OpenCode's `todowrite` tool,
subagents included.

The TUI part adds Attention, Links and Repository sections to the sidebar of a root session, polling
`work.state` every 30 seconds while it shows a session with links or a repository. A subagent's sidebar
has none of them.

## Board

The Board reads the user's GitHub work with the host's `gh` and writes three things back. Its RPCs are all
`opencode-improved` methods on the control folder; the code is `src/board/` and its types, shared with the app, are
`hoorse-oc-plugin/board` (`board/shared.ts`). Its GraphQL goes over HTTP with the token of a settings file the
plugin options name ([below](#the-boards-token-and-owners)) or else `gh auth token`'s, held in memory only, and through
`gh api graphql` when that can't carry it. It reuses the Work card's `gh` runner, query text and cache and imports
nothing from Hoorse. See [the Board](../../docs/board.md#data) for what is read, cached and stored.

| Method              | Permission       | Answers                                                                                                                                      |
| ------------------- | ---------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `board.mine`        | `session.read`   | The user's items grouped as Needs you, Waiting, Approved, Shipped (`since` is the device's midnight), from the stored sources.               |
| `board.project`     | `session.read`   | The project's columns and counts, each column's newest 50 cards, or one whole column with `expand`.                                          |
| `board.item`        | `session.read`   | One issue or pull request: body (64 KB), the last 30 comments, checks, reviews, project Status options, and an issue's closing pull request. |
| `board.folders`     | `session.read`   | The GitHub repositories each folder holds, lower-cased, for Start session.                                                                   |
| `board.sources.get` | `session.read`   | The sources and, while no project is saved, `suggested`.                                                                                     |
| `board.sources.set` | `session.manage` | Saves the sources with the `rev` read; an older `rev` is `stale_rev`.                                                                        |
| `board.status.set`  | `session.write`  | Sets a project item's Status (`projectId`, `itemId`, `fieldId`, `optionId`).                                                                 |
| `board.assign`      | `session.write`  | Assigns the user to an item. `board.subscribe` turns GitHub's watch on or off.                                                               |
| `board.link`        | `session.write`  | Adds the item to a session's Work record as a link with no agent and no message, which the Work card shows as "Linked".                      |

Reads answer `{ gh, login, error?, stale }`: `gh` is `"missing"` or `"signed-out"` when it can't run, a failed
read keeps the last good value with `stale: true` and the error, `board.mine` and `board.project` answer their last
reading (kept in plugin storage across restarts) with `stale: true` while a fresh one is read, and an item or project that isn't there is
`error: "Not found or no access"`. Nothing a GitHub failure causes throws. A write or a link that can't be done is a
`board.policy` refusal with a `code`: `scope` (the token lacks `project`), `forbidden`, `not_found`, `failed`, or
the Work card's own `session_not_found`, `work_limit`, `work_invalid`, `service_unavailable`, `service_owner_mismatch`,
`cancelled`, plus `stale_rev` and `invalid_input`. A write forgets the cached reads it changed.

Reads are cached 55 seconds per source in the process (`createWorkCache`), so devices share them, and a read that
is already running is waited on, not repeated. `board.project` pages `ProjectV2.items` for node ids and Status options
(100 a page, up to 1,000 items), then reads the cards by id in calls of 50, five at a time: one page of full cards
was a 10 second call and a 502. A card has check counts and a closing pull request's summary, not every check run;
the item page has the full list. Sources are in plugin storage under `board/sources/v1` and are written under a lock
with the `rev` the caller read. `board.link` writes through the Work card's writer, so it counts toward the record's
50 links.

### The Board's token and owners

Three options name a dotenv file and the two keys the plugin reads from it. With none of them, the Board reads with
`gh`'s own token, as it always did.

| Option           | Default | Purpose                                                                            |
| ---------------- | ------- | ---------------------------------------------------------------------------------- |
| `boardEnvFile`   | unset   | Absolute path of the file, or `~/` followed by a path under the OS home directory. |
| `boardTokenKey`  | unset   | The key in the file that holds a GitHub token.                                     |
| `boardOwnersKey` | unset   | The key that holds the owners the Board is limited to.                             |

Each key is a name (`[A-Za-z_][A-Za-z0-9_]*`), and either may be left out. An invalid option is logged once as
`board.env_options_invalid` (the option names, never their values) and ignored.

The plugin reads the file on the first Board call and again when its modification time or size changes, looking at
most once a minute, so an edit needs no restart. Lines are `KEY=value`, with an optional `export `, quotes stripped
and `#` comments; the first line for a key wins, and a key nobody asked for is never held. A missing file or key is no
setting, not an error.

Every Board call to GitHub tries, in order:

1. **The file's token,** over HTTP as `Authorization: bearer`. It is skipped when `GH_HOST` names another host (the
   token is for github.com), and after GitHub refused it, until the file changes (`board.token_rejected`, with no
   value).
2. **`gh auth token`'s token,** over HTTP, as before. A refusal here is `signed-out`.
3. **`gh api graphql`,** when HTTP can't be reached: with the file's token in `GH_TOKEN` for that child only (`gh`
   prefers it to its keyring), else with `gh`'s own auth.

While the file's token is in use the Board's `gh` status is `ok` with no `gh auth status`, and `gh` needn't be
installed. The token's scopes decide what the Status picker and the Project view can do. `board.token_source`
(`file` or `gh`) is logged each time the source changes, only on a host that has the options.

**Owners.** The key named by `boardOwnersKey` holds a comma-separated list of GitHub users or organizations, trimmed,
lower-cased and de-duplicated; an entry that isn't a GitHub login, or comes after the first ten, is dropped and
counted in one `board.owners_invalid` line. Unset, every read is as it was. Set, the Board reads only their items, in
the plugin and on every read, so every device gets it:

- `board.mine`'s six searches and the project suggestion end in a `user:<owner>` qualifier for each owner. GitHub matches
  users and organizations alike, several combine as OR, and the cost is the same, so GitHub does the filtering.
- A project's cards from repositories of other owners are dropped after the read (drafts stay), and its counts and
  `total` follow. A project of another owner reads as unset: `board.project` answers `Not in the Board's owners`, and
  `board.sources.get` answers no `project` and a suggestion from the listed owners. The saved value stays stored.
- `board.sources.get` answers `owners`. The owners are part of every cache key and kept reading, so a reading made
  under one list is never answered under another. An edit shows on the next read after the file is looked at.
- An item opened directly (`board.item`) isn't filtered. A single owner that doesn't exist returns nothing, without an
  error, which is why the app shows the list.

**Why a file.** OpenCode's environment is inherited by every shell an agent runs, so a token there could be read
with `env`. The plugin holds the token in memory only: never in a process environment, a log line, an answer, an error
(its text is cleaned of it) or storage. Only Board calls use it; the Work card, its watches and the composer's `#`
search keep `gh`'s own auth.

## Delegation tools

These read, wait, cancel and archive tools are Code Mode tools, not direct ones. `subagent_status`,
`subagent_wait`, `subagent_list`, `subagent_cancel`, `subagent_archive` and `peer_status` form the
`delegation` namespace (`src/delegation/code-mode.ts`, declared once in
`src/delegation-catalog/register.ts`). An agent calls them inside `execute`, for example
`await tools.delegation.subagent_wait({ group })`; the plugin's tools return JSON text to parse.
Each keeps its bare permission action (`subagent_wait`, …) as its `permission` option, so an
existing deny rule still hides it and refuses it.

Only `subagent_wait` and `subagent_status` are `pinned`. Since OpenCode 2.6.0 the catalog lists a
pinned tool's whole signature in every request and leaves every other tool to `search`, naming the
namespace with `(more: search)`; pinning all of them cost about 4,000 characters of every request,
a subagent's included. An agent finds the rest with `search({ namespace: "delegation" })` and calls
the path it returns (`src/delegation/code-mode.e2e.test.ts`). OpenCode's own `models` is not part of
the namespace: it stays `tools.opencode.models`, where OpenCode's agent docs send agents, and the
plugin only unpins it. An
Agent that denies `execute` is listed the same tools directly, as `delegation_subagent_wait`
and so on, so tool descriptions and attention notices name both spellings
(`tools.delegation.subagent_wait` inside `execute`, `delegation_subagent_wait` when `execute` is
unavailable; `delegationNames` and `delegationUsage` in `src/delegation/code-mode.ts` write them).
OpenCode records each nested call in the `execute` call's metadata
(`toolCalls[].tool`, e.g. `delegation.subagent_wait`), which Hoorse summarizes. A tool's own
`context.progress` would overwrite that list, so these tools never report progress.

`subagent_send` delivers its prompt with `delivery: "steer"` unless the caller passes `"queue"`: a
steer joins the child's running turn at its next step, a queue waits for the child's current work
and runs as a new turn, and an idle child starts a turn either way.

`subagent` keeps OpenCode's native direct placement, and `subagent_send` keeps its direct name. A
request without the `subagent` tool (a child at the depth limit) has no `subagent_send` either: it
could only refuse there, so `src/delegation/send-hide.ts` drops it in context, compaction and
generate requests, as `work/root-only.ts` does for the Work tools. Such a child still reaches its
parent through its final answer, the question tool and `peer_send`.
OpenCode assigns each nested Code Mode call a distinct `id` and preserves the outer
`messageID`. Hoorse's working pill reads the native
session tree and recorded edges, and completion rows use native `metadata.source: "subagent"`
notices, not the launch tool part.

The closed launch schema declares native `agent`, `description`, `prompt`, `model`, `sessionID`
plus `group`. Native input repair strips retired arguments. The `group` argument is unavailable
when host tool injection is off.

Local children retain the safety exception for a parent's single allow-all override: clear it
before the first prompt so the child's Agent restrictions still apply. Native 2.3.0 inheritance
otherwise lets that override defeat even an explicit Agent deny. Other saved parent rules inherit,
and continuing a child preserves its choice.

Interrupted-turn recovery and lost-report replay require native `serve --service`, not plain
`serve`. Use the persisted shared service when you need recovery after process restart.

Cleanup uses current native catalogs for its work set, pass-local preliminary-read sharing,
private admission budgets and a persisted cursor. Large trees accumulate work credits for an
isolated fresh attempt; the work budget is amortized, not a hard per-pass ceiling. Final archive
guards never reuse the sweep cache. Complete catalog/history reads remain prerequisites; the
budgets do not cap total RPCs or pass duration. Deletion remains settled after reload/restart
without removing delegation history. Unexpected failures back off; five attempts switch to a twelve-hour safety-net
cadence until recovery or a new delegation.

Problems and diagnostics go to OpenCode's log: a problem is a warning with a fixed code and
message, a diagnostic is a failure (warning) or recovery (INFO) transition. They carry reason
codes, never raw transport errors, credentials, prompts or response bodies. A condition that keeps failing, such as
a cleanup pass or a background fiber, logs once per quiet period rather than on every retry. Stream loss never authorizes replay, and cleanup skips a pass it
cannot verify.

The plugin finds its own OpenCode server through OpenCode's registration file, which the shared
service (`opencode serve --service`) writes; Hoorse runs only that service. The registration must
name this process and answer an authenticated `/api/info`. A server without a registration, such
as a plain `opencode serve`, has no subagents, accounts or other RPCs that call it back. At load
the plugin removes `OPENCODE_PASSWORD` and `OPENCODE_SERVER_PASSWORD` from the environment,
including the native one, so tools, terminals and MCP children never inherit a plain server's
password. MCP children start after plugin load only when the
plugin is already installed; a package still being installed starts them first.

Hoorse pins this repository to an exact commit. OpenCode loads the deployed absolute path as a
local plugin and does not auto-update it. Deploy its locked source and skill assets, then install
production dependencies with scripts disabled. OpenCode themes and the TUI theme
selector come from each host's dotfiles, not from this repository.
Build dist/cc-proxy at the dependency pin; keep the in-process
pool and launcher on the same cc-proxy commit. See
[Hoorse deployment](https://github.com/ragokan/hoorse/blob/main/UPDATE.md).

Daemon annotation delivery
and app message-schema acceptance stay in Hoorse's `packages/server/src/opencode/plugin-*.e2e.test.ts`
suites. This repository has no runtime or test dependency on Hoorse.

Claude sessions launch through ccProxyPath with the run subcommand. Manage accounts with
cc-proxy. The plugin carries OpenCode session, parent and fork IDs to the launcher and owns
pool activation [inside OpenCode](#cc-proxy-ownership). Hoorse reads that pool through
`ccproxy.quota.get` and `ccproxy.accounts.check`, which return cc-proxy's own `/quota` and
`/accounts/:id/check` replies, and invalidates on `ccproxy.event`, which carries each pool event once
per process, plus a `quota` event when the pool starts. A process that does not own the proxy answers `ccproxy.unavailable`.

Web tools use OpenCode's native catalog, including through Claude's MCP bridge. Pages are read with
`fetch` inside `execute`, under the `webfetch` permission: OpenCode 2.7.0 has no `webfetch` tool. The
default catalog offers a direct `websearch` when available. With `experimental.full_codemode`,
`execute` offers `tools.websearch({ query })` (a flat array of results) instead. The plugin does not
supply a search provider or override permissions.
Configure `websearch.provider` and allow the `websearch` permission in OpenCode to search without
prompting. Agent-specific permissions
can override the global rule, and an Agent that denies the `websearch` permission is not offered the
tool. `websearch: false` disables native search; the setting removes the direct tool
(`src/accounts/claude/websearch.test.ts`). Search providers
may require their own connection or environment credential.

cc-proxy supplies the Claude model list, so `providers["claude-agent"]` needs no hand-written
models. Keep native Claude Agent `configDir` unset when using cc-proxy: OpenCode would select
folders for its own transcript lookup and rotation, while cc-proxy chooses the actual account
home. The plugin points OpenCode at its launcher when OpenCode imports it, so OpenCode's
startup model probe also runs through cc-proxy and learns each model's context window. A
launch that starts before setup waits up to 20 seconds for `ccProxyPath`. OpenCode 2.7.0 probes
again at every start, since the launcher's path is new in each process, so a model cc-proxy
added since is listed after a restart. The plugin never switches the Claude Agent connection
while models are listed: OpenCode hides them until the probe behind a switch ends, and turns
that start meanwhile fail.

### Claude launcher binary

Every Claude launch runs `src/accounts/claude/launcher.ts` in a process of its own, through a short
script (`wrapper.ts`) that `OPENCODE_CLAUDE_PATH` names. As source that is a Bun start per launch
(about 80 ms of CPU and 57 ms of wall time with a warm transpile cache on a quiet host); the AOT
`claude-launcher` that `scripts/build-binaries.ts` builds from the same file takes 12 ms and 15 ms
(`scripts/bench/process-start.ts` measures both). The script runs the binary when one is installed and current,
else the source as before. The lookup is `src/shared/installed-binary.ts`'s:
`HOORSE_CLAUDE_LAUNCHER_BINARY` if set (authoritative; a missing file means source), else
`~/.local/bin/claude-launcher`, the `Hoorse Beta.app` / `Hoorse.app` bundle's `Contents/MacOS/claude-launcher`
(or `claude-launcher-<platform>-<arch>`), or the checkout's `artifacts/claude-launcher-<platform>-<arch>`.

A binary counts as current when `claude-launcher --hoorse-launcher-stamp` prints this checkout's stamp
(`launcher-binary.ts`): a hash of the launcher's source files and the cc-proxy pin it bundles. A binary built
from other source is not chosen. Every folder that opens looks again, so an app update that removes or replaces the
binary is followed without an OpenCode restart; only a new or changed file is started for its stamp. Between two
folders the script itself runs the source when the binary is gone or newer than the script. A replaced file
with an older date than the script is noticed only by the next folder. The script's `# launcher:` comment line says which
one it chose and why. The binary does not need `BUN_BE_BUN`, which an AOT OpenCode cannot provide.

Plugin options for Claude:

| Option                 | Default                                            | Purpose                                                                                                                                  |
| ---------------------- | -------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `ccProxyPath`          | `cc-proxy`                                         | Standalone cc-proxy executable. A missing executable produces an explicit error.                                                         |
| `ccProxyRoot`          | unset                                              | Absolute account/state root. Activates one retained proxy in a non-stdio OpenCode `serve` process; see [ownership](#cc-proxy-ownership). |
| `ccProxyUrl`           | owned proxy, else root config port (7474 if unset) | Proxy origin for the `/cc/v1/events` hand-off subscription.                                                                              |
| `ccProxyHelperHome`    | `<root>/helper`                                    | Credential-free home used by OpenCode's resume lookup. cc-proxy maintains its shared `projects` link.                                    |
| `ccProxyEventsGraceMs` | `30000`                                            | How long the `/cc/v1/events` stream may stay down before it is a reported problem; the proxy can be starting. Fixtures shorten it.       |

### cc-proxy ownership

With an absolute ccProxyRoot, the first active Location in a non-stdio OpenCode serve process
starts one process-wide pool. Cold discovery alone does not activate a Location. One-shot stdio
children do not become owners; they use the existing loopback API or the launcher's offline
fallback. The plugin retains the first owner across Location eviction. Root changes
need an authorized restart. Valid pool config edits still apply live.

OPENCODE_IMPROVED_CC_PROXY_OWNER=1 or 0 gives the intended process an explicit override; do not
export it in a shell profile. Capture and scrub it before spawning children. An invalid override
or unclassified argv with a configured root is reported once. The owner retries an unavailable
loopback bind or busy SQLite startup without taking over a listener. Only the owning process
uses the pool for Claude auth feedback.

OPENCODE_IMPROVED_CC_PROXY_OWNER=external makes the process read the pool of a cc-proxy pool
host, a separate process that owns the pool and its listener (cc-proxy's `host/`; `bun
scripts/pool-host.ts` compiles it with the image budget the in-process pool gets from the
plugin). The plugin starts no pool: it reads the host's control API at `ccProxyUrl` (else the
port in `config.json`) with the token in `<ccProxyRoot>/secrets/api-token`, and an OpenCode
restart leaves the pool and its streams running. Quota and Check ask the host on each read and are
unavailable when it does not answer; the launched-account and failed-login reads behind Claude
auth feedback give no verdict then, so nothing is checked or replayed. The host's own problems go
to its stderr, not OpenCode's problem log.

A host whose cc-proxy `config.json` sets `remotePool` uses another host's pool and runs nothing
of cc-proxy ([remote pool host](https://github.com/ragokan/cc-proxy#remote-pool-host)). The
plugin starts no owner and follows no event stream; each launch execs Claude Code at the pool
host, with no offline fallback to this host's logins. Each Hoorse quota read or Check reads the
pool host's status once. Check cannot renew a login there: it rereads the status. The pool host
sends its clients no events, so the plugin reads its status every 30 seconds while a Location is
loaded and sends `ccproxy.event` (`quota`) when it changes, including when the pool host goes away
or comes back. Hoorse then reads again.

Embedding tests join cleanup with shutdownPluginService(). Production OpenCode has no plugin
stop hook for this owner: process exit releases the listener, and the next server must warm a
Location again. On macOS keep the service in the login user's GUI context and verify Keychain
access in that process.

Set context windows per model with native `providers.<provider>.models.<model>.limit.context`
in `opencode.jsonc`; aliases and newly discovered models need their own entries. In isolated
OpenCode 2.2.7 tests, context-only retained existing input and output limits after discovery.
Claude models need no entry: OpenCode 2.6 caps their window at 432,000 itself (automatic compaction near
367,200), and a pin would override that cap. If a Claude model does get an entry whose native
output limit is known to be zero, set `limit.output: 0` too: before Claude's discovery finishes,
a context-only entry can temporarily use OpenCode's default output limit instead.

The SSE client lazily reads `~/.cc-proxy/secrets/api-token`, re-reads it after a 401,
and reconnects with backoff. It abandons an attempt that has no response headers after 15 s or
receives nothing (the proxy sends a heartbeat every 15 s) for 45 s, then reconnects. Session switches and reconnects change the routing
marker at the next user turn, preserving Claude's parked tool results until then.
Disconnects invalidate the retained transport immediately. While disconnected,
each new user turn relaunches through cc-proxy, so recovery does not wait for SSE.
A remote pool client has no event stream by design and is not disconnected: its marker
holds across user turns, and only a placement change in the pool host's polled status
(its availability, an account's enabled, state or eligibility, or the pool becoming spent)
queues a handoff at the next user turn. Window utilization ticks do not.
OpenCode restarts Claude with resume; no continuation prompt is sent.
When the proxy is unavailable, cc-proxy owns fallback to the last pinned home;
the plugin's event subscription never blocks a session.

With OpenCode's native automations enabled by default, a positively identified
cc-proxy pool refusal with a usable countdown creates one native one-shot recovery
in the same Claude session/model. The deadline is the reported recovery plus a
**60-second buffer** and a stable **0–30-second per-session jitter**
(`POOL_RESUME_BUFFER_MS` / `POOL_RESUME_JITTER_MS`); there is no plugin retry setting.
Native failure stays failed. Ordinary provider errors and unknown reset times do
not schedule work. Each genuine user-work generation gets at most **three automatic
resume attempts** (`POOL_RESUME_MAX_ATTEMPTS`), reserved durably before admission.
A still-exhausted scheduled wake uses the next buffered attempt. If a background result
wakes the session early and hits the same reset window, the original wake and budget stay.
OpenCode retains the terminal result; the wrapper closes the session's Claude transport so
the process does not wait for the reset. Successors, Location reloads and full process restarts do
not reset the budget. A direct user prompt or an explicit **`subagent_send` from the
child's parent agent** starts new work and resets it: the parent is
the child's user. Parent sends carry explicit `parent-work` input provenance; they
do not rely on missing schedule metadata. Once spent,
no further resume is scheduled: retain the amber **“Usage limited”** warning without
a recovery promise, and deliver the normal failure notification. There is no budget
configuration knob.

The plugin still owns this recovery: native `ClaudeSessionHooks` explicitly sets `retry:false`
because Claude Code owns request retries. Generic request rate-limit/retry-after handling does
not parse cc-proxy's exit-75 stderr countdown and cannot replace the durable recovery automation.
`src/accounts/claude/exhaustion.test.ts` requires exactly one refused launch and the preserved countdown.

Plugin-internal inputs carry `opencodeImprovedInput: { type: "automatic", kind }`
provenance and **never** reset a spent budget: scheduled wakes, completion/attention
and child-input notices, and any other plugin
injection. Native `metadata.automation` and legacy `metadata.schedule` are always automatic. Unknown reserved provenance is
non-resetting. Explicit parent work carries `type: "parent-work"`; unmarked native
prompts remain the direct-user path. Synthetic execution alone does not grant a
fresh budget.

The native row is named `Claude pool auto-resume` and carries the exact
`POOL_RESUME_PROMPT` from `src/accounts/claude/quota-delay.ts`. It is a one-shot prompt
automation owned by and targeting the stopped session. Clients read its active `nextDueAt` through
`/api/experimental/automation?sessionID=…`; unrelated automations are not recovery.
OpenCode migrates live plain-prompt schedules with the same name, prompt and owner/target,
renaming `sch_…` to `aut_…`; the plugin reads old pointers with the new ID. Finished schedules
are not migrated. Since 2.6.0 OpenCode admits the wake as a synthetic message
(`metadata.source: "automation"` beside `metadata.automation`), which runs no prompt hook: the first
`experimental.step` of the execution it starts claims it from the inbox, and reconciliation reads the
newer of the latest prompt and the latest automation wake. Its text explicitly identifies
automatic recovery—not a new user request. New prompts, archive/delete and a subsequent
execution that finishes without renewing recovery cancel the pending wake. **An idle native Stop emits no event:**
clients must delete the owned automation before calling interrupt, and invalidate
their automation read after cancellation and native execution/reconnect events.
Native OpenCode has no automation-change event or atomic cancel of an already-admitting
wake. Ambiguous create responses retain ownership intent and never authorize a
second create from an empty read in the same process. Ownership records carry a
process generation: after a full process restart, reconciliation adopts a matching
native row or releases an old intent whose row is definitively absent. A Location
with automations disabled defers its own reconciliation without starving other Locations.
Unexpected transient failures are recorded per entry; the scan still processes the
remaining entries, then propagates the failures to the existing subscription
retry/backoff owner. A final-event failure therefore retries without new session
activity or a restart.

**Accepted cancellation race:** a create whose acknowledgement was lost can
become visible only after cancellation. Deleting that row during prompt preparation
cannot veto native admission, so one late automatic turn may still run. The recovery
message tells the agent to check history and, if a user-authored message arrived after
the usage-limit stop, **do nothing, use no tools, create no schedule and end immediately**.
Automatic schedule messages do not count as newer user requests. The plugin removes
the cancelled row and does not re-arm its wake, even if that turn is still usage-limited.
The intended impact is one short no-op turn, not atomic cancellation: brevity/no-op
compliance is an agent instruction, not a native execution fence.

For a matching native row with `status: "active"`, use raw epoch-ms `nextDueAt` to
show amber **“Usage limited · resumes automatically at HH:MM”** with cancel via
`DELETE /api/experimental/automation/:id` (`client.experimental.automation.delete({ automationID })`).
Keep the native failed outcome and suppress the generic “Session failed” notification
for this recognized recovery state. Do not promise recovery when automations are disabled
or no usable reset exists. To disable automations, set top-level `"automations": false`;
manual prompts still work when disabled.

Pending recovery holds delegation settlement and automatic cleanup until reconciliation releases
ownership. Native OpenCode reports recovery completion. Releasing a hold publishes
`rpc.opencode-improved.delegation.changed` so observers can refresh without polling. Exact-owned completed automation
rows are retired during reconciliation; a successor is durably owned before its predecessor is
retired. Unrelated user automations remain intact.

Native 2.3's initial parent report is `state="error"` and carries the usage-limit countdown, not
the buffered automatic-resume deadline; waiting automations do not count toward its running-background tag.
The tool's static guidance tells callers not to replace or re-prompt that child and to use
wait/status. Recovery requires enabled automations, a usable reset and an unspent attempt budget.

Cleanup integrations that already check active native automations can additionally
call exported **`hasPendingPoolAdmission(ctx, sessionID)`** from
`src/accounts/claude/auto-resume.ts`. This storage-only check covers the window before
a native row exists, excluding cancelled/released intents. The existing
`hasPoolRecovery(ctx, sessionID)` also covers later completion holds and remains used
by successful-child cleanup; neither check adds polling or performs a native read.

**Background refresh.** The plugin option `boardRefresh: true` (off when absent) makes the service that owns the
OpenCode process read again, every 5 minutes after a first pass 30 seconds after it starts, the readings of `board.mine`
and the saved project that a device asked for in the last 7 days, so the Board opens from a reading at most a few minutes
old. A slot read in the last 4 minutes is skipped. A rate limit waits until GitHub's reset, any other failure 10, 20, 40
and then 60 minutes. The loop lives as long as the process, not a Location (OpenCode unloads an idle Location after
`location_idle_timeout`); it starts with the first request after a restart. `board.sources.get` answers
`refresh: true` while it runs.
