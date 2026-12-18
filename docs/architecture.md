# Architecture

Hoorse is a UI for OpenCode V2. Put execution behavior in OpenCode, then its config, then
hoorse-oc-plugin (oc-plugin). The Hoorse daemon supplies the app's connection and host services.

```text
Mac / iPad / Android
        ↕ authenticated Hoorse WebSocket
Hoorse daemon
  ├─ allowlisted OpenCode calls and filtered native events
  └─ files, push, problem log
        ↕ HTTP / SSE on loopback
OpenCode shared service (launchd agent; default port 49374) ← TUI / Desktop
  └─ oc-plugin: subagents, cc-proxy, accounts, annotations
```

OpenCode never calls a Hoorse daemon. Sessions and subagents work without one. A host's
subagents stay on that host's OpenCode service. A daemon never connects to another daemon; the
app connects to each host directly ([connected hosts](connected-hosts.md)).

## Owners

| Package                                                 | Boundary                                                                                                                                             |
| ------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `packages/server`                                       | Hoorse admission, OpenCode bridge and service ownership, retained host services                                                                      |
| [`packages/oc-plugin`](../packages/oc-plugin/README.md) | OpenCode plugin: subagents, in-process cc-proxy Claude pool, accounts, annotations, config, MCP folder choices and git actions; never imports Hoorse |
| `packages/protocol`                                     | Hoorse envelopes, permission names and binary framing; native payloads remain OpenCode's                                                             |
| `packages/client`                                       | The daemon client; `opencode.call`, event demand and the [worktree project fold](data-model.md#plugin-storage)                                       |
| `packages/app`                                          | The Hoorse app (NSH): Mac, iPad and Android phone client over the daemon protocol                                                                    |
| `packages/cli`                                          | Daemon, host and OpenCode-service administration; use OpenCode for session commands                                                                  |

Read [OpenCode](opencode.md) for service hosting, [session lifecycle](agent-lifecycle.md) for
execution, and [data model](data-model.md) for persistence.

OpenCode owns native Promise registrations and event iterators. The plugin runs its workers and
resources on the host's Effect runtime. OpenCode remaps plugin imports to host modules, so keep
source exports: bundling another Effect runtime breaks that identity.
The daemon and the app never load Effect, which alone costs about 44 ms and 27 MB at import:
`scripts/build-binaries.ts` and `packages/app/scripts/check-release-bundle.mjs` fail on a bundle
that holds it, so a plugin sub-path they import must not pull it in.

Location cleanup releases folder resources and rolls back partial setup. Process coordinators
own separate service scopes so folder eviction cannot stop cc-proxy, admitted Git
mutations or retained observers. Shutdown interrupts the entire worker tree, joins actual Promise cleanup,
then releases resources; a failed release does not strand the others.

An embedding owner must await the plugin's exported the plugin’s stop before stopping
OpenCode. Admission stays closed afterward. OpenCode exposes no public process or plugin-disable
finalizer, so raw exit, crashes and plugin disable cannot promise joined cleanup, and a Location
finalizer cannot stand in for that missing boundary.

cc-proxy shares the owning OpenCode server's process and fetch budget; it has no independent OS
job. A native restart interrupts its Claude requests too. [Accounts](accounts.md#claude-launch)
owns activation, ownership overrides and Keychain requirements.

## Transport

[Daemon bootstrap](../packages/server/src/server/bootstrap.ts) composes one upstream event
stream shared by app demand, push and problem intake. Keep trusted daemon observations separate
from app subscriptions: disconnecting the app must not stop push or problem collection.

Keep these Bun constraints when changing the transport:

- Disable Bun's fetch idle timeout for long native calls and give each caller an AbortSignal
  deadline. A connection that stalls before SSE headers needs a deadline too.
- Send every native request but a GET or HEAD on its own connection (`keepalive: false`). OpenCode
  closes a connection 60 s after its last response (6 s before 2.6.4) and Bun keeps it pooled
  longer. When that close meets the next request, Bun sends a GET again on a new connection but
  fails a POST with ECONNRESET ([oven-sh/bun#45138](https://github.com/oven-sh/bun/issues/45138)). The test
  fixtures' clients (`openCodeClient` in `test-utils/opencode.ts`) follow the same rule.
- Await the existing physical-send boundary. Queued backpressure waits for drain; a dropped
  frame or a socket that closes before drain is failed delivery. A successful `send()` call
  alone does not prove delivery.

The boundaries are [native requests](../packages/server/src/opencode/connection.ts) and
[physical sends](../packages/server/src/server/websocket/physical-socket.ts). Wire recovery and version drift
belong to [protocol compatibility](protocol-compatibility.md).

Text compression is opt-in per app:

- An app lists `deflate` in its hello's `compression`. Once its plain `/ws` socket is admitted, the
  daemon sends all of its text as compressed binary frames
  (`packages/protocol/src/binary-frames/compressed-text.ts`). Each frame refers back into the
  socket's last 32 KiB of text. The daemon keeps only that window per admitted socket and
  compresses each frame against it on its own, so a send stays synchronous.
  - Every client the app can adopt as a host's must ask, including one that only probes an
    address. A client that leaves it out gets plain text and nothing reports it.
- Everyone else gets Bun's shared permessage-deflate for text of 8 KiB or more: the CLI, any client
  that omits `compression`, and any socket before admission. A dedicated per-socket deflate
  context would compress as well, but uWS allocates it at upgrade, before admission: about 218 KB
  of daemon memory per unadmitted socket, against 9 KB with the shared one.
- Binary frames are never compressed; file bytes are often compressed already.
- A frame the client cannot read leaves its window behind. The client closes with 1007 and
  reconnects, and from then on that client asks for plain text, so a bug that repeats on either
  side can't drop every socket. Each socket starts a new window. A daemon without compression
  support drops the field, so either side alone keeps plain frames.
- `/ws/e2ee` stays uncompressed. Compressing before sealing would show the relay how
  compressible each record is ([encrypted routes](security.md#encrypted-routes)).

## Daemon process

The daemon is one Bun process (`packages/server/src/server/daemon-process.ts`). It takes the
`hoorse.pid` lock in its home, writes `daemon.log` itself and serves. What brings it back depends
on what launched it:

| Launched by                                | On a restart                                    | On a crash or SIGKILL |
| ------------------------------------------ | ----------------------------------------------- | --------------------- |
| launchd, through `hoorse daemon run`       | Exits 75; launchd's `KeepAlive` relaunches it   | launchd relaunches it |
| `hoorse daemon start`, as the Mac app does | Starts its successor (`--replaces`), then exits | See below             |

A stop exits 0 and removes the lock, so launchd leaves the daemon down. A stop that arrives during a
restart wins. A restart leaves the lock with `listen: null`; a lock left with an endpoint means the
daemon died while serving, and the next one logs a warning. A successor waits for the daemon it
replaces to exit, then takes its lock and keeps its `startedAt`, which names the launch, so the
Mac app keeps owning the daemon it started. The PID changes on every restart, and Settings
confirms a restart by that.

Nothing manages a daemon `hoorse daemon start` launched, so two things bring it back after a crash:

- The daemon itself, after an uncaught error or rejection, if it was listening for at least 10 s and
  was not itself started after a crash in the last 10 minutes (`--crash-relaunched-at`). It
  empties the lock's endpoint, starts its successor and exits. A daemon that keeps crashing stays
  down and logs "Not starting the next daemon after a crash so soon".
- The Mac app, while it is open and owns the daemon. It polls the lock. A lock left
  behind with an endpoint is a crash, and the app starts a daemon. A lock without one is a restart
  in flight, so the app waits for the successor first. A removed lock is a stop, which the app
  leaves alone. Repeated crashes back off.

The two never both start a daemon after the same crash: a daemon's own successor keeps the
launch's `startedAt`, which the app follows as its own, and a successor that finds another live
daemon in the lock exits. A SIGKILL, a native crash or an out-of-memory kill with the app closed
leaves the daemon down until the app next starts it.

`hoorse daemon start` passes `daemon.log` as the daemon's stderr, so a crash report Bun prints
outside JavaScript lands there too ([diagnostics](diagnostics-log.md)).

## Local daemon while the app is open

The Mac app can run the installed `hoorse` binary. Its daemon ownership and the daemon's
OpenCode ownership are separate records. External hosting never grants the daemon native stop
authority; managed hosting owns only its recorded native instance. Hosting, credentials and the
OpenCode quit order and restart rules are in
[OpenCode](opencode.md#service-hosting).

The Mac app tells apart three owners of the daemon in its home. `app` is the daemon its owner record
names. `service` is the one the user's launchd agent runs: launchd's PID for
`com.ragokan.hoorse.daemon` (`launchctl list`) equals the PID in the daemon's lock.
`hoorse daemon service` installs nothing, so launchd is the only record of that service; any
failure to ask counts as no match.
Everything else is `other`. The app never stops a `service` or `other` daemon, and Settings names
the owner in the Local daemon status. Only an `other` daemon gets the "A daemon is already running"
notice, since a service daemon is there on purpose: it keeps the phone and the other hosts connected
while the app is closed.

## Mac app profile

The Mac app keeps its saved hosts, window state and settings in
`~/Library/Application Support/Hoorse` (its
`dataDir` in `packages/app/nsh.json`, which stays the same when the bundle ID changes).
