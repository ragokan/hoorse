# Server development

Read the [repository guide](../../CLAUDE.md) first. This package owns daemon transport,
admission and retained host services, the OpenCode bridge and native-service
control. The [architecture](../../docs/architecture.md), [permissions](../../docs/permissions.md)
and [OpenCode integration](../../docs/opencode.md) own the system rules.

Use the repository launchers and the explicit private home from
[development](../../docs/development.md). Package-local `start` does not select a private
home for you. OpenCode service isolation is separate from the daemon home; follow the
[ad-hoc testing guide](../../docs/ad-hoc-daemon-testing.md) for temporary services.

Run a changed test file from this package:

```bash
bun test --isolate ./src/opencode/transport.test.ts
```

Use the [OpenCode harness](../../docs/testing.md#opencode-harness) for native integration
checks. Never invoke bare `opencode`, including for a version probe: the harness selects
the cached tested binary and isolates native state. Follow the
[runner rules](../../docs/testing.md#runners) before starting tests.

From the repository root, run `bun run build:shared` before cross-package checks, then
`bun run typecheck` and `bun run lint`. Read
[protocol validation](../../docs/protocol-validation.md) before changing wire schemas.
