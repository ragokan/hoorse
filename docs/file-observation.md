# File observation

OpenCode owns repository observations. Read native VCS state for the folder being viewed.
Booting a Location can start its MCP servers; do not read every session folder eagerly. See
[MCP folder policy](mcp-servers.md).

## Git

For the visible folder, the composer and sidebar share the native Git reads: `vcs.get` supplies
branch and provider information, and branch-mode `vcs.diff` supplies the totals shown in the pill
and sidebar. Hoorse has no dedicated Git panels or Git actions.

OpenCode 2.4 has no general working-tree change event, so a visible pill probes `vcs.status`
every two seconds and on `filesystem.changed`. Don't use `vcs.diff` for that poll: it returns
patches, hundreds of KB for a large change. Don't sum status counts in place of diff totals:
status covers only uncommitted changes, including untracked files. The pill shows branch totals
since the merge base, including commits, even when status is empty.

Reread `vcs.diff` only when status changes, after a branch, plugin or worktree event or a
reconnect, and on a five-minute refresh. OpenCode 2.4's VCS routes expose no commit SHA, so a pull,
reset or rebase that leaves status unchanged can take until the next five-minute refresh to show,
or until the chat reopens if it was closed.

A cold VCS read can be empty while repository detection and plugin activation finish, and empty can
also mean a clean folder. Retry an empty result once, after `plugin.updated` or one second. Don't
add a daemon Git poller for a readiness race.

The daemon runs no Git. Folder search is OpenCode's `fs.find`, which applies `.gitignore` itself.

## Open files

An open file tab follows its file on disk through `fs.file.subscribe.request`. Listeners share one
observation per canonical file. The observer watches the parent directory without recursion and
debounces events before restatting that file. If the watch fails, it polls instead. The final
listener's departure releases the observation (`packages/server/src/server/file-explorer/observer.ts`).

Keep these subscriptions separate from native Git demand. The connection owner is
`packages/server/src/server/session/files/files-session.ts`. File tabs are read-only: the daemon
saves no edits to files in a folder.
