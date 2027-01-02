# Memory

Working agreements and lessons from earlier work. [STATUS.md](STATUS.md) owns the current state;
[AGENTS.md](CLAUDE.md) and `docs/` own product, code and testing rules; [UPDATE.md](UPDATE.md) owns
releases. Keep each fact with its owner. Notes about real machines, devices and accounts stay out
of this public repo: they live in `~/.config/hoorse/machines.md`.
Keep here only what any task can trip over, and every "never" rule. A note about one kind of work
belongs in its doc: tests in [testing](docs/testing.md), devices and QA recipes in [qa](docs/qa.md),
tooling and measured costs in [development](docs/development.md), code traps in
[coding standards](docs/coding-standards.md#traps), deploy windows in [UPDATE.md](UPDATE.md#lessons-from-earlier-windows).

## Hard rules

- **Go with native stuff:** use OpenCode's `opencode.jsonc`, tools, permissions and APIs first. Add
  plugin or Hoorse code only when OpenCode cannot do it natively, and say why in the change.
- Don't bring back a feature the maintainer removed without asking: terminals, file editing, Git panels, and on the
  Board the My work, Pull requests and Sessions views, the view switch, the sidebar GitHub section and the Board row's
  count (0.1.3), and New session's New worktree (0.1.4: agents create worktrees through OpenCode when a task needs
  one). Remove worktree, through OpenCode's worktree API, stays at the maintainer's request, and no more than that.
- **Cost beats saved lines.** A change that noticeably raises network traffic, reconnects, wakeups, CPU, battery,
  memory, phone bundle size or start time, or makes anything slower or worse, is not worth its saved lines. Removing a
  fallback must not start retries, polling or re-fetching of what the fallback settled (a reader for old cached data
  must not make every launch refetch it from the host). The report for such a change names its cost.
- Keep [project catalog reads](docs/data-model.md#plugin-storage) free of Git and native Location
  probes. Native Location reads can activate a project.
- **Never edit, switch branches, pull, rebase, reset, stash or install in the live checkout** that
  OpenCode loads oc-plugin from (`~/coding/hoorse-live`). OpenCode reloads the plugin on any file
  change, so a checkout there changes the running server's plugin. Work in a worktree or another
  clone. Only the [bump procedure](UPDATE.md#plugin-checkout) moves that checkout, with every
  server that loads it stopped.
- Never stop, restart or probe an installed Hoorse daemon (port 3737) without the machine owner's
  authorization. Approval to install Hoorse doesn't cover quitting other apps or stopping a shared
  OpenCode; [UPDATE.md](UPDATE.md#deployment-execution) owns the execution plan.
- Don't quit or restart other apps on someone's machine. Stay inside the requested device-QA scope.
- Never print passwords, credential values or environment dumps. Read staged dotfile diffs for
  secrets before committing. Don't copy live account credentials between machines or services;
  [accounts](docs/accounts.md) owns home and sign-in rules.
- **Never kill processes by pattern** (`pkill -f`, `killall`): kill only the PIDs you started. macOS
  `pkill` stops reading options at the first pattern, so `pkill -f X -U $(id -u)` adds `-U` and the
  UID as patterns, and `-U` matches every Chromium helper's `--lang=en-US`; that has killed an app
  window and browser tabs. Broad patterns against `opencode serve` or browsers kill other workers'
  fixtures.
- Never put synthetic CPU burners or parallel stress loops on a machine that runs someone's own
  daemon, OpenCode and apps. Use controlled clocks and gates for timing fixes.
- Enable the repo's hooks once per clone with `git config core.hooksPath .githooks`: pre-commit runs
  `bun fmt --staged`, pre-push runs the scrub guard. Don't run installers that replace them. Ask
  before adding dependencies; follow [dependency setup](docs/development.md#prerequisites).
- Agent shells can inherit production `HOORSE_HOME` and account credentials. Set a private
  `HOORSE_HOME`, clear inherited account credentials, and point test devices at the isolated host.
  An unset-only fallback can write production state.
- A private `HOME` does not isolate the macOS Keychain. Use a file-backed credential store for Claude
  fixtures. Run fixture Git with `GIT_CONFIG_GLOBAL=/dev/null` and `GIT_CONFIG_NOSYSTEM=1` so it
  doesn't inherit `osxkeychain` configuration. Sign the compiled smoke ad hoc, not with personal keys.
- Settings can edit the global OpenCode config. If you keep it in dotfiles, re-add those edits
  there; never apply a stale dotfiles copy over app edits
  ([config ownership](docs/opencode.md#config-and-plugin)).
- A change that makes something slower or worse than before is reverted to the old behavior unless
  the fix is small. Don't redesign in the same change.
- Run a launchd service from one fixed regular file, never a symlink, so one Full Disk Access grant
  covers later builds. A deploy kit blocked by another OpenCode process waits until it is gone; never
  kill a server you do not own ([UPDATE.md](UPDATE.md#lessons-from-earlier-windows)).
- A daemon directory search on macOS resolves an excluded folder's parent, never the folder: opening
  `~/Desktop`, `~/Documents` or `~/Downloads` raises a prompt nobody answers
  ([why](docs/coding-standards.md#traps)).
- Keep network-failure work in isolated fixtures; [ad-hoc testing](docs/ad-hoc-daemon-testing.md)
  owns service isolation.
- A desktop-owned daemon stops when Hoorse.app quits. A host that must keep its daemon through app
  quits runs a CLI-started daemon or the launchd service ([UPDATE.md](UPDATE.md#deploy-a-daemon)).

## Lessons

- Measure a speed-up before building it: estimates from reading the code have been off by orders of
  magnitude. Judge a change by speed, CPU use and memory use; battery follows CPU. Disk, install and app or binary
  size never matter, so a larger artifact is fine whenever one of those three improves, and a smaller one is no
  reason to take a change. Ship a change only when it is faster than before or no worse.
- Another chat's message is a `user` message with `metadata.sessionOrigin.sessionID`. Code that means the person's own prompt must check it.
- OpenCode filters `/api/event` by `types` on the server, its SDK's `event.subscribe` on the client. The SDK stream cost the plugin about 2.7
  times the subscriber CPU, so it keeps its own `runtime/event-hub.ts`.
- NSH: a component body must not write a signal (debug builds warn). To register something from one, keep a plain `Map` and bump a
  revision signal after the run, as `features/palette/state.ts` does.
- One release number means one wire ([protocol compatibility](docs/protocol-compatibility.md)): stamp the new number before a build with
  a changed wire reaches a device.
- Message IDs do not sort in transcript order: automation prompts are `msg_aut_*` (after every `msg_2…`)
  and a queued prompt keeps its admission ID. Order messages by their place in `timeline.messageIDs()`
  or the index, never by comparing IDs. The chat outline rail did, and its marked tick stuck on the
  prompt before the first automation prompt for the rest of the chat
  (`features/timeline/outline/model.ts`, `MessagesRailEntry.tsx` holds one).

## Working with agents

- Talk to the maintainer in a few short, plain lines: what is done, what comes next, what needs them. Leave out SHAs
  and branch, job and helper names unless asked; long technical replies have drawn "simpler, please".
- Take the recommended option and say which one you took. Ask, with the question tool, only for what the maintainer
  alone decides: a visible change, a product direction, a restart that interrupts their sessions. Show before/after
  frames without waiting for an answer; a stable still never ships a visible change the maintainer hasn't seen.
- Subagents report only to their parent and never ask the user or raise Attention items; the root session asks and
  relays the answer.
- Start each implementer in its own worktree, from the base named in its brief, with explicit file
  ownership. Give concurrent workers disjoint files and send related follow-ups to the existing
  owner. Give shared UI components one owner; consumers use that owner's commit so the merged app
  has one implementation.
- Make briefs self-contained: the maintainer's words, screenshots, starting files, exclusions,
  acceptance checks and the absolute report and evidence path. When rebuilding existing behavior,
  read the [app guide](packages/app/AGENTS.md) first and report what the implementation reused or
  changed.
- Heavy commands, not agent count, are the limit. They go through
  [admission](docs/caching.md#heavy-commands), one at a time per agent: package wrappers take a
  slot themselves; never background several heavy commands at once, and shut simulators down when
  done. Run builds and tests through the build-runner script ([AGENTS.md](CLAUDE.md#quick-start)).
- Put an independent review on each completed change, started as the branch lands. Archive finished
  workers once their branches are merged and their evidence is safe; an archive must wait for the
  agent's own background jobs.
- Check a worker's CI claim in the run's own `result`, `result-full` and `summary.txt`
  ([CI](docs/testing.md#ci)); workers have reported runs that never happened. Have a reviewer check
  any claim that skipped work costs users nothing.
- Persist reports outside any checkout, by absolute path: untracked worktree evidence disappears
  with the worktree. Keep scratch under your worktree or `~/.cache` and delete it when done.
- An agent in a foreground watcher may not read steering until that command returns. Keep watchers
  in the background when you need to steer the agent.
- Reusing dependencies must not make a worktree read another branch: a whole `node_modules`
  symlink once made typecheck consume another branch's protocol. Keep package links and shared
  declarations local. [Shared builds](docs/development.md#workspace-package-builds) owns build order.

## Merging a branch

A branch passing alone does not prove the merge: each branch's targeted runs miss tests outside its
files. Trial-merge, verify the combined tree, then land.

1. Read the report, diff and UI evidence. Check claims and unresolved limits against the result.
2. Have the owner merge the base branch and resolve conflicts in its own worktree. Check
   `git rerere status` before merging CHANGELOG: a recorded resolution once silently dropped lines
   from a later merge. For a `bun.lock` conflict, take the base's version and run `bun install`;
   never hand-merge it.
3. Review account and lifecycle code after multi-branch merges, and compare the retained test files
   with the owners' branches: conflict resolutions can silently revert logic and delete tests while
   the remaining checks pass. Run the repo gates and the tests for callers affected by deleted
   exports, changed fakes or new imports. After a removal, grep the tests for the removed test IDs,
   labels and files. A plugin or protocol type change also needs the app's `nsh check`: a branch whose own checks
   passed made a field non-nullable and broke the app's fixtures. [Testing](docs/testing.md) owns commands and
   [QA](docs/qa.md) the evidence bar.
4. If a trial is red, keep its failure log, back out only the unpublished trial and return the
   failure to the owner. Don't weaken the regression or push the red trial.
5. Run [CI](docs/testing.md#ci) on the verified head (`bun scripts/ci-local.ts <sha>`) and record its
   `result` before calling it CI-verified. Confirm a result's commit contains the landing. For a
   lone flaky failure, rerun `ci-local` on the same head, which repeats only the failed step. Before
   attributing a timing failure to the commit, check load and run the failing test alone.

## Gotchas any task can hit

- Before building release artifacts, and after restoring or deleting shared source, delete the
  generated `packages/*/dist`, then run `bun run build:shared` and `bun run typecheck`: ordinary
  emits leave stale declarations that hide missing source.
- A fresh worktree needs `bun install --frozen-lockfile` before any test: the Bun preload needs
  `@ark/aot` to precompile ArkType types. Repeat the install after a rebase or merge before
  typecheck: stale `node_modules` can fail far from the change.
- Run `sh .githooks/scrub-guard.sh --base auto --head HEAD` and `node --test scripts/radius.test.mjs` (in `packages/app`)
  before a gate. The first rejects a machine's name in STATUS, and the second fails when a change removes a legacy radius without
  lowering its count (2026-12-23: two gate runs lost).
- A test that fails once in many runs can be a real bug. Force the overlap you suspect in a test before you call it timing: a lost automatic
  resume showed up twice in 65 runs, then in every run once reconciliation ran without a pause (2027-01-01).
- `rb.sh --pull <path>` resolves the path from the command's directory, not the worktree root. Run from
  `packages/app` and pull `artifacts/x.png`. A wrong path fails rsync and makes `rb.sh` exit 1 after the
  tests passed.
- `rb.sh` runs its command as argv: `rb.sh -- 'a && b'` looks for a program named `a && b` and exits 127. Wrap a
  compound command in `sh -c '…'`, and start it with `nsh check || exit 1;` rather than `nsh check && for …; exit $fail`,
  which exits 0 after a failed check. `nsh test` takes one path per call.
- `rb.sh -- 'for s in a b; do …; done'`, one quoted argument with no program in front, has printed the command back and exited 0 without
  running it (2027-01-02). For several steps write a script file in the worktree, run `rb.sh -- sh <file>`, and check that the output has
  each step's result.
- Root `bun run typecheck` and `bun run lint` don't cover `packages/oc-plugin`: run both inside it too. `bun run knip` skips the app until
  `nsh check` has run there.
- Single-quote the command you give `rb.sh`. In double quotes your own shell expands `$f` first, so a
  `for f in …; do nsh test $f` loop ran a bare `nsh test`, the app's whole headless suite, in every pass, and its
  `| tail` hid that for 37 minutes while the run held a slot. Pass `--timeout` (900 s for a test set) and name every
  test file.
- A squash merge gives a branch's commits new patch IDs, so `git cherry` and `git log --cherry` list them as missing
  from a release that has them. Check a commit by its content: look for its added lines in the release.
- The stash list is shared by every worktree of a repository, and `git stash push -- <path>` with
  nothing to stash creates no entry, so a following `git stash pop` applies another agent's stash.
  **Never use `git stash`** in agent work: commit, write a patch (`git diff > file.patch`), or leave
  the change in the worktree. To test a file at `HEAD`, check it out in a separate worktree.
- `git worktree add -b <branch> <path> origin/main` leaves the branch tracking `origin/main`. Run
  `git branch --unset-upstream` before the first push so a bare `git push` cannot target main.
- `gh search` shares a 30-per-minute quota across agents. A rate-limited search can look empty
  through a JSON pipeline; check `gh api rate_limit` before trusting it.
- `watcher | tail` returns `tail`'s exit code, so a watcher that failed or is still running looks
  done. Write the watcher's output to a file and read its exit code, or use `set -o pipefail`.
- The agent shell is zsh, and so is the remote shell of an `ssh host '…'` command. Use Bash or `sh` for multi-path
  scripts; an unquoted string of filenames or PIDs is one zsh argument (a remote cleanup once killed nothing). Do not edit a script while a background Bash process is reading it. That includes `rb.sh`: zsh reads a script as it
  runs, so a run already waiting for a slot reads the new bytes at its old offsets and dies with `parse error near …`
  (it killed a Beta train's build). Write the edit to a copy and `mv` it over `rb.sh`: running instances keep the old file. zsh's builtin
  `log` shadows macOS's: call `/usr/bin/log show` or `/usr/bin/log stream`. In a refspec write `"${S}:refs/heads/main"`:
  zsh reads `$S:r…` as the `:r` modifier, so `git push origin $S:refs/heads/main` pushes nothing. In scripts use `/bin/ls`:
  a shell alias has hidden output before. macOS's system Python lacks `tomllib`; use a Homebrew
  Python when needed.
- NSH's `Command` keeps Escape from the `Dialog` around it: close the dialog from `onCancel`.
- A headless web frame is the desktop idiom even at phone width. Use a simulator for iPhone pictures.
- `bun fmt` on a 100 KB+ file once truncated it, so edit large files by hand and check the size.

## Devices

- Read [driving devices](docs/qa.md#driving-devices) before touching a device.
- Agents share a physical phone through a lock file. A launcher or NSH in front means the phone
  is free; a call, Hoorse or any other app in front means its owner is using it, so wait. Press Home
  at the end of each run, unless told to stop; then send no more input.
- On a physical iPad, drive it only for QA you were asked to do.
- App storage copies contain saved host passwords. Keep them private and delete them after
  inspection. Don't reset all storage to clear a session-cache problem.
- Typing into a form over adb: hide the keyboard before tapping the next field. A tap under the
  keyboard lands on a key, and the next `input text` goes into the previous field; that once put a
  secret into a visible field.
- Don't kill a shared adb server while another agent holds a device.
- Never put a device into Do Not Disturb.
- Launch apps with `am start -n <package>/<activity>`, never `adb shell monkey`: `monkey` turns the
  phone's auto-rotate back on. On Android 12+, the system backs a launcher-started root task into
  the background, but a direct `am start -n` can finish it. NSH's
  [`hoorse-android-task`](packages/app/native/hoorse-android-task/Cargo.toml) calls `moveTaskToBack`
  for unconsumed Back so the task keeps its state.
- Recording on a personal phone: record into `/data/local/tmp`, never `/sdcard`, so nothing reaches
  the Gallery; delete each file right after the pull, and delete the raw videos on the Mac once the
  frame timings are extracted, keeping a few still frames. Heads-up notifications cover the top of the
  screen and land in captures: never tap there while one shows, and delete any capture that holds one.
- Samsung Auto Blocker turns itself back on about every 30 minutes and cuts ADB. Its owner turns it
  off by hand: plan phone steps as short bursts and never change it yourself
  ([driving devices](docs/qa.md#driving-devices)).

## Release and deploy

[UPDATE.md](UPDATE.md) owns artifacts, service setup, shutdown, rollback and installation;
[STATUS.md](STATUS.md) owns the remaining release gates. Nothing in this repo
uploads or publishes. Every release runs as Hoorse Beta first, from the final tree, before production
ships ([Hoorse Beta](UPDATE.md#hoorse-beta)).

- Install only after that exact head passes CI and independent review.
- Dry-run every window, refresh and rollback until it passes on an idle host before applying it.
- When a window stops the agent's own host, start it from another machine.
- After a machine's window, don't stop OpenCode a second time: if the plugin, cc-proxy and OpenCode
  are unchanged, do a Hoorse-only refresh on the same OpenCode PID.

## Trustme

- OpenCode applies a model declared under `providers.<id>.models` after plugin transforms and reloads
  `opencode.json` within seconds, so a running instance takes a new model with no restart and the plugin's model list
  doesn't gate it. A `model.list` reply carries each provider's settings, API key included: never print it.
- Trustme Android install-over must compare the installed APK's signing certificate first (never uninstall on
  mismatch; ask the manager). The package script refuses mismatches, and iOS device builds are never installed
  by the script.
- `bun run t` and `bun run typecheck` skip Trustme's tests, and the gate's harness job is the only one that runs them. Run
  `bun test --isolate ./trustme/<file>` and `bun check -i -p tsconfig.harness.json` after a change there.
- The web build is split, so a module's top level can run before NSH has the app's information: read `appInfo()` when you need it, never into a
  constant (2027-01-02: the web shell sent an empty version and its daemon refused it).
- Trustme never says Hoorse: a text a Trustme build can show takes `APP_NAME` (`core/native/app-channel.ts`), and
  `scripts/check-release-bundle.mjs` fails a Trustme bundle with the word (`scripts/trustme-words.mjs` lists the strings
  no Trustme screen shows). Tests resolve `#trustme` to off.ts, so only the built bundle can check this.

## Where else to look

Keep reports and evidence outside checkouts ([AGENTS.md](CLAUDE.md) says where) and copy evidence
out of worktrees before pruning them. [docs/nsh-upstream-issues.md](docs/nsh-upstream-issues.md)
lists the NSH issues Hoorse waits on.
