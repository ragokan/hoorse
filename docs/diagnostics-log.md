# Problem log

Read retained warnings and errors in Settings → Logs.
`daemon.log` also contains lower levels. The problem log belongs to the daemon and holds only the
daemon's own warnings and errors; every app that reads a host's Logs reads the same entries.

## Sources and retention

The daemon logger's warn and error output enters the log, including OpenCode version diagnostics.
Apps and the plugin report nothing to it.

Native General and Explore definitions and overrides do not create catalog warnings.
Unexpected monitor/archive failures include a fixed stage and an allowlisted reason code; raw
exception messages are not diagnostic context.

Identical occurrences group by fingerprint, with a count, first and last seen, a stack/cause chain
when supplied and up to five recent contexts.

The store applies expiry on load, list and flush (`expireProblems` in `packages/protocol/src/problem-log.ts`).
Warnings expire seven days after the last occurrence and errors after thirty; recurrence renews
retention. Delete and Clear remove entries at once.

The store refuses new distinct entries at its 8 MiB ceiling instead of rotating existing ones.
Refused occurrences are counted. Keep this bound when adding context; increasing a list-response
size affects the wire too.

## App failures

The app keeps no problem log. Show actionable failures in the UI that raised them; send failures
no screen shows to the app’s local diagnostic output. If the runtime already logged a caught
error, the recovery boundary should offer recovery, not log it again.

## Silent failures

A `catch {}` or `.catch(() => undefined)` that does nothing hides a failure.
The lint plugin’s silent-catch rule (`NO_SILENT_CATCH_MESSAGE` in `scripts/lint/hoorse-plugin.mjs`)
rejects an empty `catch` or a no-op `.catch` handler unless a comment inside the handler or on the
line above explains why dropping the failure is correct. Otherwise log it in the app or daemon,
or rethrow it to the caller. Returning a fallback (`.catch(() => null)`) needs no comment.
Tests are exempt.

The common correct cases are a serial queue's tail (the caller gets the failure through the
returned promise), closing a client or reader whose result is already decided, optional haptics,
and best-effort cancels. If you cannot explain why dropping the failure is correct, log it.
`no-floating-promises` runs in the root lint (`.oxlintrc.json` sets `typeAware: true`): a promise that runs
detached is `void promise` with a comment saying why, never a bare call. The oc-plugin lints with its own config,
where the type-aware rules stay off.

## Privacy and storage

Redaction and grouping run through `packages/protocol/src/problem-log.ts`. Never log tokens,
account files, raw config or command output as diagnostic context. Redaction is not permission to
log secrets.

The store is `$HOORSE_HOME/problem-log.json` (`packages/server/src/server/problem-log/store.ts`),
written privately and atomically. If it cannot be read, the original is moved aside before a new
store is created. If preservation fails, keep the run's problems in memory rather than overwrite
the unreadable file. Readable older stores still load; the next write drops their client logs,
batch IDs and plugin IDs.

## Interpreting raw diagnostics

Logs keeps sustained OpenCode event-stream incidents after recovery so their total duration and
attempt count remain visible. Brief outages and per-call transport transitions stay INFO.
A 60-second warning, one ten-minute ongoing milestone and the completed incident share an
`incidentId`. Recovery's warning level preserves that history and does not signal a new failure.
Passive [native service diagnosis](opencode.md#persistent-shared-service) is captured at the ongoing
milestones; recovery carries the last observation, not a fresh health verdict.
Incidents are process-local: after a daemon restart, its absent interval has no observations to
continue. Retained warnings are historical evidence rather than persistent health state.

Daemon timing uses one record per fixed operation and severity per minute, with additional
principal/device caps; the next accepted record carries the number suppressed. Client IDs in
these records are hashed. A successful cold start or explicit restart is elapsed service work,
not a request failure. Native bodies, query values, prompts and command output are not retained.

"OpenCode answered slowly: <operation>" is a successful answer that took at least eight seconds;
it becomes an error at ten. A slow service can delay a batch of calls, so Logs keeps one such
answer per severity per minute. Shorter answers still have per-operation timings in `daemon.log`.
A call that failed is named for the failure: "OpenCode did
not answer in time: <operation>" (the call deadline), "OpenCode was not available: <operation>",
"OpenCode is still activating this folder's plugins: <operation>" (folder activation), or
"OpenCode call failed: <operation> (<code or HTTP status>)". Logs groups by message, so each
failure is its own entry, with a line naming what to check. Cancelled calls and native HTTP 404s
on session-scoped reads stay at info; another client may have removed the session.
A native route that keeps failing with `opencode_unavailable`
for 30 seconds warns. An HTTP answer from the route or a minute without another failure clears
that streak. The continuously monitored event stream reports service outages separately.
A typed quota refusal names cc-proxy; a host that never configured the pool is expected.
Native calls use that record rather than a second `ws_slow_request`. The record separates native
HTTP work (including body read and parse) and folder activation. `daemonMs` includes activation
and excludes native-RPC WebSocket serialization and send. `nativeBodyBytes` is not the client's
wire-envelope size. A client/server timing difference therefore does not measure network time.

Native automation-list reads scoped to a session or folder can discover the feature is disabled there;
there is no enabled bit on a session. The exact native schedule-disabled 403 is expected and stays
at info. Other 403s and failed automation writes remain problems. See [automation scope](forms.md#automations).

Other inbound RPCs use `ws_slow_request: <operation>`. From 500 ms, timing stays at info below
eight seconds; eight seconds warns and ten errors.
`wireResponseBytes` is the serialized correlated reply size when available. The shorter
daemon-local timing also helps isolate expensive local work:

- `ws_slow_connect` carries `helloWaitMs`, from socket open to hello arrival (including client
  stalls as well as network time), and `admissionMs`, the daemon’s password check. It stays at info
  unless `admissionMs` alone reaches one second. Every `Client connected via hello` line carries
  both fields.

`daemon.log` keeps these timing records at either level. Settings → Logs retains warnings and errors, not info.
Machine reads wait on SSH to another Mac, and OpenDesign usage reads wait on their
own API. Their timing stays at info; each surface reports its own failures.

When a client transition exposes `closeCode`, it is the last close code reported by the transport
for that attempt, not the locally requested disconnect code. It is null until a transport close
arrives and resets on the next attempt. A reasonless `1006` reports an abnormal transport end,
not its cause.

The daemon's info-level `Client disconnected; waiting for reconnect` record in `daemon.log`
carries `socketAgeMs` since the socket opened. `lastInboundAgeMs` is the time since the socket's
last inbound frame of any kind, measured through its [application lease](connected-hosts.md#app-wake).
It is null until the client's first liveness ping, about 10 s after connecting, and when the
daemon closed the socket itself, which logs its own record first. Clients ping every 10 s, so
an age well above that means the client went quiet before the drop. Neither age identifies why
the socket closed.

OpenCode's stderr is not captured: the shared service logs to its own files, whoever launched it.

Printed `hoorse daemon service` definitions collect manager stdout/stderr in
`$HOORSE_HOME/manager-logs/output.log`: timestamped metadata, `0600` files in a `0700` directory,
a 1 MiB active file plus one archive, and a 64 KiB collection budget per manager launch. The reader
keeps draining after the budget or a file failure.
The shell execs the daemon, preserving its PID; it does not supervise a pipeline. No raw launchd
file is created. Apply a new definition only during an authorized service update.

Current `daemon.log` records use numeric Pino levels.

## Native-only diagnostics

Some failures need OpenCode or the external service to fix them: MCP session expiry and
connection refusal, optional capability listing, and a provider's premature WebSocket close.
Hoorse does not add mutation retries. Correlate the native endpoint, lifecycle phase, attempt count and recovery from
sanitized metadata, never payloads or credentials.

## Settings

A level-filtered clear deletes exact shown IDs, so hidden levels and later arrivals survive.
Cached offline or stale history is read-only; reconnect and refresh before deleting it.

## Access

`daemon.logs.list.request` and `daemon.logs.report.request` require `daemon.read`; delete/clear
require `daemon.manage`. The list response carries only the daemon's log. The daemon acknowledges
each legacy report batch as a duplicate even without a store: it retains nothing, so the sender
can discard the batch.
The CLI has no logs command; read `daemon.log` directly.
