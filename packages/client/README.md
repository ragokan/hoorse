# @hoorse/client

Use this checkout's client with its Hoorse daemon; it is not published. Build shared packages
before importing them from Node or the app; see
[development](../../docs/development.md#workspace-package-builds).

From a Node.js 22 or Bun script, create a `DaemonClient` (`@hoorse/client/internal/daemon-client`)
with an explicitly chosen daemon WebSocket URL ending in `/ws` and a script `clientId`.
If the daemon requires a password, pass `process.env.HOORSE_PASSWORD` as `password`.
Await `client.connect()` before making requests and `client.close()` in `finally` to
release sockets and owned subscriptions.

The package root exposes subscription types. Files and config are `DaemonClient` methods.

The export map also exposes the OpenCode [tunnel](src/opencode/tunnel.ts), and [Node transports](src/node/index.ts).
`DaemonClient.opencode` provides native OpenCode calls and events through the daemon.
OpenCode owns sessions and models; see the [OpenCode integration](../../docs/opencode.md).
Entry points under `@hoorse/client/internal/` are for this repository's consumers.

Follow the [wire compatibility rules](../../docs/protocol-compatibility.md) when changing
these shared packages.
