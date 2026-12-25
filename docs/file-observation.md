# File observation

OpenCode owns repository observations. Read native VCS state for the folder being viewed.
Booting a Location can start its MCP servers; do not read every session folder eagerly. See
[MCP folder policy](mcp-servers.md).

## Git

For the visible folder, the composer and sidebar share the native Git reads: `vcs.get` supplies
branch and provider information, and branch-mode `vcs.diff` supplies the totals shown in the pill
and sidebar. The Git tab reads and acts through the daemon's own `git.*` RPCs
(`packages/protocol/src/git.ts`, `packages/server/src/git/`): `git.status` gives the exact
staged/unstaged/untracked split, `git.diff` one bounded per-file patch (512 KiB / 4000 lines, else
`tooLarge`), `git.branches` / `git.commits` / `git.commitDiff` history (a commit's patches stop at
4 MiB together, since the app's socket drops a message over 8 MiB), `git.worktree.unreachable`
(what removing a worktree would lose), and the mutations
`git.stage`, `git.unstage`, `git.discard` (explicit paths only, the app confirms first),
`git.commit`, `git.branch.checkout`, `git.stash` (push/pop/find) and `git.sync` (fetch, pull
`--ff-only`, push without force). Reads require `files.read`; mutations `files.write`. Expected
refusals (dirty switch, rejected push, empty commit message) come back in the reply's `error` field,
not as an `rpc_error`. A hook's refusal reads as its last lines, since git adds no error line of its own. The daemon runs git with argv arrays only
(`GIT_TERMINAL_PROMPT=0`, no shell), refuses the home/system folder as a repository, reads paths as
names rather than patterns, turns off `core.fsmonitor` (a command from the repository's config that
every index read would run; hooks and filters still run), keeps them inside the work tree, and queues mutations per repository
root.

Staging everything refuses while a file is unmerged, so conflict markers are not staged wholesale;
staging that one file by path resolves it, which the app offers only file by file (its section
Stage all skips conflicted files and "Stage all & Commit" is disabled).

Discard goes back to what the picked row is compared with. From Changes the file returns to the
index, so staged edits survive; from Staged (`staged: true`) it returns to HEAD. A new or renamed
file is removed only with `untracked: true`. Conflicted files are refused, and submodules and nested
repositories are discarded from inside them.

"Stash & switch" names its stash `hoorse: switch to <branch>`. `git.stash` `find` returns the newest
one made on the current branch and `pop` takes that entry by commit id, so a newer stash of yours is
never popped in its place.

The daemon creates branches without tracking. When a branch's upstream is the remote's default
branch under another name, a push goes to the branch's own name and tracks that; any other
upstream is left to `push.default`. A pull fetches outside the repository's queue and only
fast-forwards inside it, so a slow remote doesn't block status.

OpenCode 2.6 has no general working-tree change event (`filesystem.changed` comes with a branch
switch, not with an edit), so a visible pill probes `vcs.status` when a tool or a run in the folder
ends, when the window gets the focus back, on `filesystem.changed`, and every ten seconds for an edit
made elsewhere. A probe runs several git processes on the host, over 100 ms of CPU in a repository of
3,000 files: don't shorten the interval without measuring it. Don't use `vcs.diff` for that poll: it
returns patches, hundreds of KB for a large change. Don't sum status counts in place of diff totals:
status covers only uncommitted changes, including untracked files. The pill shows branch totals
since the merge base, including commits, even when status is empty.

A folder that holds repositories (or is a subfolder of one) has no usable native totals. The pill
then sums each repository's uncommitted lines from `git.status` and never reads `git.commits`: the
reader is coalesced, bounded and stopped while the app is hidden ([the Git feature](../packages/app/src/features/git/README.md#composer-pill)).

Reread `vcs.diff` only when status changes, after a branch, plugin or worktree event or a
reconnect, and on a five-minute refresh. OpenCode 2.4's VCS routes expose no commit SHA, so a pull,
reset or rebase that leaves status unchanged can take until the next five-minute refresh to show,
or until the chat reopens if it was closed.

A cold VCS read can be empty while repository detection and plugin activation finish, and empty can
also mean a clean folder. Retry an empty result once, after `plugin.updated` or one second. Don't
add a daemon Git poller for a readiness race.

The daemon's git RPCs run on request only (no poller or file watcher). The Git tab asks again after a
tool succeeds or a run ends in its folder, since OpenCode sends no event for an agent's writes
([the Git feature](../packages/app/src/features/git/README.md#composer-pill)). Folder search is OpenCode's
`fs.find`, which applies `.gitignore` itself.

## Open files

An open file tab follows its file on disk through `fs.file.subscribe.request`. Listeners share one
observation per canonical file. The observer watches the parent directory without recursion and
debounces events before restatting that file. It also restats every 5 seconds: a watch on the parent
says nothing when a folder above it is removed or renamed, and if the watch fails the restat is all
there is. The final listener's departure releases the observation (`packages/server/src/server/file-explorer/observer.ts`).

Keep these subscriptions separate from native Git demand. The connection owner is
`packages/server/src/server/session/files/files-session.ts`. File tabs are read-only: the daemon
saves no edits to files in a folder.
