# Ad-hoc daemon testing

Use a private in-process daemon for files, admission or daemon administration, and the
[OpenCode harness](testing.md#opencode-harness) when the behavior belongs to native sessions,
plugin policy or the tunnel. Never use the main daemon or the user's OpenCode registration.

<a name="kept-daemon-surfaces"></a>

## Daemon surfaces

Add a test under `packages/server/src/server/` and reuse
[createTestHoorseDaemon](../packages/server/src/server/test-utils/hoorse-daemon.ts).
[retained-services.e2e.test.ts](../packages/server/src/server/retained-services.e2e.test.ts)
shows client setup and cleanup.

Run the specific file from the server package with `bun test --isolate ./src/server/<file>.test.ts`,
isolated as the [shared machine](testing.md#shared-machine) rules describe.

The helper defaults to a temporary root and an ephemeral loopback listener. `close()` stops the
daemon and by default also removes its root, including a supplied `hoorseHomeRoot`. Use
`cleanup: false` only when your fixture owns later cleanup, such as retaining state across a restart.

The server test preload isolates XDG state. The discovery helper's default environment is
private too. Supplying `opencodeDiscovery` replaces that default: provide a complete private
environment. Any bridge endpoint, service file or control folder must belong to your test.
Use the [OpenCode harness environment](testing.md#opencode-harness) for custom child processes;
spreading `process.env` and changing only HOORSE_HOME can reach a real OpenCode service.

## Native sessions and plugin behavior

Use a real harness service plus `startFakeModel()` for deterministic turns. For native SDK calls, use the
returned `client`. For a tunnel or policy check, compose the plugin and connect an admitted
`DaemonClient` to a daemon configured for that same isolated service.

Reuse [bridge.e2e.test.ts](../packages/server/src/opencode/bridge.e2e.test.ts) and
[client.e2e.test.ts](../packages/server/src/opencode/client.e2e.test.ts) rather than inventing
another service-discovery layer. Point the SDK, event bridge and plugin calls at the same isolated
service. An HTTP call to a different service can pass while the event stream is empty.

For app behavior, use the [opencode-host fixture](testing.md#app-fixture), which owns that whole
stack.

## Timing, logging and cleanup

Wait for the first ping/pong before asserting a socket lease expires. Observe the exact state,
frame or file being tested: a connected socket does not mean the discovery read has completed,
and an idle native execution does not mean a batched browser update has arrived.

A helper supplied with a silent logger does not verify daemon logging. Start the daemon process with
`startDaemonProcess` (`packages/server/src/server/test-utils/daemon-process.ts`), as
[daemon-problem-log.e2e.test.ts](../packages/server/src/server/problem-log/daemon-problem-log.e2e.test.ts)
does, when checking the real log pipeline. Executable product launch goes through
`daemon-process.ts`, not `createHoorseDaemon`.

Always clean up in `finally`, including failed startup. Use port `0`, retain identities only when
the test needs a restart, and remove only directories and process groups the fixture owns.
