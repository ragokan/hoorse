# Hoorse daemon

The Bun daemon serves HTTP and WebSocket clients, bridges OpenCode, and retains host, file, push and problem-log services. OpenCode runs sessions and persistent PTYs.

- [Architecture](../../docs/architecture.md) and [OpenCode integration](../../docs/opencode.md): ownership and deployment boundaries.
- [Development](../../docs/development.md): prerequisites, the separate OpenCode service, build sync and the CLI.
- [CLAUDE.md](CLAUDE.md): rules for server contributors.

After completing the development prerequisites, start the dev server from the repository root with a private dev home:

```bash
HOORSE_HOME="$PWD/.dev-home/hoorse-home" bun run dev:server
```
