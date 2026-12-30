# Memory

Working agreements and lessons from earlier work. [STATUS.md](STATUS.md) owns the current state;
[AGENTS.md](CLAUDE.md) and `docs/` own product, code and testing rules; [UPDATE.md](UPDATE.md) owns
releases. Keep each fact with its owner. Notes about real machines, devices and accounts stay out
of this public repo: they live in `~/.config/hoorse/machines.md`.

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

## Lessons

- In NSH, a right-aligned child in an `items-end` column can keep its intrinsic width even when the column is capped.
  Cap the child against the column when its content must wrap, as with pasted text in a user message.
- A plugin RPC runs inside OpenCode, so its latency is its awaits times the event loop's delay, and a
  busy host (about ten running sessions) makes each await tens to hundreds of milliseconds. A handler
  that probes per project (`projects.list`: a stat each, and about a dozen filesystem calls for every
  icon-less one) idles at a few ms and took 10 to 14 s there. Measure the idle cost, then the same code with an event-loop
  hog beside it, and keep per-project answers in `ttlMemo` ([data model](docs/data-model.md#plugin-storage)).
- Diagnose native replay, authoritative page application and measured row visibility separately.
  A ready transcript with zero rows may never have requested a page: compare replay cursor and
  selected page before changing placement. A missing measurement does not prove an offscreen row;
  a nondestructive placement fixture does not explain a production socket close or a blank that
  clears on swipe. See [timeline sync](docs/timeline-sync.md#changing-demand-on-a-live-stream)
  and [stream disclosures](docs/agent-stream-disclosure.md).
- Reserve disclosure geometry before paint ([stream disclosure state](docs/agent-stream-disclosure.md#state-that-survives-a-remount)).
  For a virtualized picker, check the keyboard target against the viewport: `scrollToIndex` can
  use estimates before the row mounts. Stop retries without progress. Allow one late-mount
  correction only if the target is unchanged and the user has not taken over scrolling.
- Darwin rejects `ulimit -v`. Bound thumbnail rendering by source pixels, workers, wall time and
  output size ([OpenCode tunnel](docs/security.md#opencode-tunnel)).
- For reconnect QA, control the clock and hold the handshake across both wake signals. Assert dial
  counts, not route changes. Open the saved session inside passive backoff; for probe handoff, close
  its admitted socket and refocus inside the same one-second retry window. Check a second project
  draft during cooldown.
- For refusal QA, let the previous opening paint first so a retap starts a new attempt. Test the
  first refusal before and after the wait deadline; read Logs through a healthy host and expect
  one wait report in either case. Replay focus on the rendered route without reopening it or
  changing visibility, with production problem reporting enabled. Session-open and resume own
  wait reports; focus can add connection evidence. A healthy startup can still warn about
  content under CI contention.
- For resume QA, connect the peer before backgrounding and drop it while suspended. Compare the
  folder and correlated-outage controls with base before changing attribution.
- When one open chat costs far more data than another, compare their folders before their
  transcripts: the composer's diff-stat pill reads the folder's Git state while the chat shows, and
  a large uncommitted change made an idle chat cost a phone 10–15 MB a minute
  ([file observation](docs/file-observation.md#git)). Count native reads and response bytes per
  route before blaming the transcript sync.
- A native route returning HTTP 200 does not prove a cold Location's plugin is ready. Follow
  [the activation contract](docs/opencode.md#cold-location-activation) before plugin calls.
- Manage Claude accounts with `cc-proxy account` on the host that runs the pool; check readiness
  with `cc-proxy doctor` or `cc-proxy status` and follow [Claude launch](docs/accounts.md#claude-launch)
  for post-restart Location warm-up. Other hosts reach that pool through `remotePool`. Hoorse reads
  it through `ccproxy.*` and exposes only the authorized [Check action](docs/accounts.md#claude-pool)
  beyond reading. A separate listener needs its own planned cutover. A warm plugin install does not
  prove both private source dependencies are reachable: [rehearse a disposable install](UPDATE.md#plugin-checkout).
- Verify recovery through a working user action and a client reload. Restored files alone missed a
  stale folder error in the mounted session screen. For failed Create, edit and retry in the same
  mounted form before reloading; a relaunch can hide stale view state.
- For Android connection QA, measure WebSocket upgrade and hello as separate milestones, then
  check the Connections row. A TCP accept does not prove hello, and requesting close does not
  prove a pending dial cannot complete. Observe the old attempt as well as its replacement.
- History ancestry tests must cross the active/archive boundary as well as remove a parent; an
  archive-list root alone does not prove an orphan ([History](docs/history.md)).
- For sidebar filter races, record row identities and their groups before releasing the held
  replies. A settled screenshot cannot detect a row that was briefly visible or in the wrong group.
- For routing races, gate the pending native reply and assert the destination before releasing it;
  a fast retry hides the failing order.
- `useFetchQuery` rejects `staleTimeMs: Infinity` at runtime, not in typecheck: give fetch
  queries a finite stale time.
- `src/app/idle-wakeups.test.tsx` pins how many timers wake a visible idle app, and only the merged gate runs it
  against every feature at once. A new poll shares an existing timer or moves the pin in its own commit with the
  reason: run that test on any branch that adds a poll or a timer.
- Before changing permission defaults, cycle the presets in the launcher and in an existing
  session: the launcher keeps its draft through a full cycle and a Custom override advances to Ask.
  Check native child-session inheritance against explicit Agent restrictions
  ([tool authority](docs/permissions.md#tool-authority)).
- Measure a speed-up before building it: estimates from reading the code have been off by orders of
  magnitude. Judge a change by speed, CPU use and memory use; battery follows CPU. Disk, install and app or binary
  size never matter, so a larger artifact is fine whenever one of those three improves, and a smaller one is no
  reason to take a change. Ship a change only when it is faster than before or no worse.
- Runtime cost of our dependencies, measured 2026-12-17 on an M4 Pro (Bun 1.5 AOT daemon, Bun 1.4 plugin,
  headless QuickJS app; ranges over 5 to 9 interleaved runs): none is worth replacing, so don't audit packages for
  CPU or memory again. The daemon holds a 13 MB footprint (an empty AOT `Bun.serve` holds 4.4 MB), 59 µs of CPU a
  request and 0 idle CPU; stripping its ~800 KB of unread outbound validators saved 0.6 MB and no CPU, because
  ArkType creates validators lazily. `effect` is loaded by neither the daemon nor the app (alone it costs 44 ms
  and 27 MB at import); the plugin uses the host's. In the app every runtime package initialises in under 1 ms
  together, a frame validates in 0.4 to 18 µs, and the Lezer passes cost 0.02 to 0.2 ms a streamed chunk. The
  plugin's entry imports in 42 to 48 ms (64 to 78 ms CPU): `arktype/runtime` 10 ms, `cc-proxy/control` 21 ms,
  `jsonc-parser` 4 ms, `eventsource-parser` 1 ms. Bun 1.5's `node:crypto` has no chacha20-poly1305 ("Unknown
  cipher"), so noble stays (280 MB/s, 17 µs per 4 KB). Keep Bun's transpiler cache on for the plugin (off: 25 to
  50% more CPU at load). Report: `~/.local/state/hoorse/deps-runtime/REPORT.md`.
- Start-up, streaming and switch cost, measured 2026-12-18 (release Mac host on the GUI build host, headless QuickJS, isolated
  OpenCode; evidence in `~/.local/state/hoorse/night/perf-app/`). Don't lazy-load features to speed up start-up: the
  top-level code of every module, the protocol and the client together runs in 3.5 ms (653 app modules), and natives,
  core, fonts and mount take 0 to 2 ms each, on the Android emulator too. A cold `open()` of 1 s (Mac) or 1.5 s
  (emulator) is the test host, not the app. A session that streams without being shown makes no commit and costs no
  measurable CPU: one run read 2.4% of a core with nothing streaming, 17% with the shown session streaming and
  12.5 to 12.8% with five more. Compare phases of one run: the same six streams read 41% in a run with other builds on
  the host. Thirty minutes of six streaming sessions: footprint 128 MB, 174 MB after six minutes, then flat (181 to
  182 MB, 0.05 MB a minute); the JS heap grows 0.08 MB a minute. A switch to a 2,000-message chat is two frames (worst
  JS commit 33 ms). Six streams through the daemon cost it 5 ms of CPU a second. The plugin adds about 17 MB of JS heap
  (240 modules of code) and 40 MB of RSS to OpenCode; `effect` is the host's there (imports in 1 ms).
- What a chat costs besides the app's own CPU, measured 2026-12-25 on 2.6.7: a `vcs.status` starts several git processes, 90 to 160 ms of
  CPU in a repository of 3,300 files (with `core.preloadIndex` off as well). The composer pill asked every two seconds, so an idle chat on screen cost the host 5 to 8% of a core
  against the app's 0.03%. No measurement of the app or the daemon shows it: count the requests a screen makes (the fixture's `fake.call`)
  as well as its CPU. A streamed reply's JS halved the same day (instructions a second 410 to 282 million); what is left is the 60 Hz reveal
  and AppKit's commit. Compare instructions, not CPU %: they repeat within 3% on a busy Mac. On a Mac in use a simulated click can put the `--target macos` window behind a
  full-screen one: the app is then in the background, draws no stream, and measures as almost free. Read `lifecycle()` around each
  measurement and switch chats with `navigate`. Evidence and the function profiler:
  `~/coding/hoorse-reports/streaming-cost-2026-12-25`.
- Archive and Mark as done latency in the isolated harness was mostly the event arriving after the
  RPC reply (archive ~48 ms of ~58 ms; done ~37 ms of ~45 ms), not the RPCs themselves (~10 ms and
  ~8 ms). Optimistic app state removes the wait; keep the server round-trip counts unchanged unless
  the plugin can do a quiet single-session archive without repeating its inspection.
- A `slice`/`endsWith` check on an append-built string flattens it, which makes the work O(n)
  again. Length plus resets is the design.
- Correlate a remote Mac's `pmset -g log` with its daemon's listen and accept times before timing
  recovery. An app-owned daemon can be shut down before clamshell sleep; a maintenance wake then
  does not reopen its listener.
- OpenCode's official Android UI lives in [anomalyco/opencode-android](https://github.com/anomalyco/opencode-android).
  Use its own release tag for mobile behavior and the pinned OpenCode tag for the server contract.
- The OpenCode SDK schema drops undeclared tool file fields. Use the tool metadata record for
  additive snapshot dimensions without changing native attachment content.
- Font smoothing: macOS `auto` draws text about a third heavier than `antialiased` at the same weight (body ink, measured at 1x). The code face's stack snaps 350 and 450 to a neighbouring face where SF Mono does not resolve (Menlo on the build Mac), so its weights keep their old numbers. NSH's plain `Text` with no weight class draws 400 whatever `fontWeight.normal` says; only class-based text follows the table. Measure ink per glyph in a frame before moving a weight token.
- Bundled fonts are Mac, desktop web and Android only: `registerFont` of a `?url` asset is async, so `App.tsx` awaits `prepareBundledFonts()` before `mount`: it reads `Storage` and registers only the saved bundled choice(s) before the first frame (System registers none; Settings picks register on demand). Static imports of all fonts made every Mac launch pay for all three (46–59 ms vs 26–30 ms first frame); lazy registration after mount swaps fonts visibly. NSH names a font by its name-table family (Inter 4.1 is "Inter Variable", not "Inter"), so resolve bundled choices from the registered family. NSH Android `registerFont` parses WOFF2 with skrifa and sets the `wght` axis via `Typeface.Builder.setFontVariationSettings` (range clamped 1–1000), so the same WOFF2 files draw at exact variable weights there too. iOS bundles no font: `package-mobile.sh` adds the `hoorse-no-bundled-fonts` resolve condition (`scripts/no-bundled-fonts.mjs`) to iOS mirrors only, so `#bundled-font-files` is `font-files-none.ts` and no asset ships; `check-bundled-fonts.mjs --none` checks it. Android keeps the fonts and checks them present. Packages built with a bare `nsh package` (not the script) would still carry the files.

- NSH `<If when>` chains nested over numeric or truthy values can leave a stale branch on screen
  when the value changes. Compute one state enum and render flat `<If when={state() === "..."}>`
  blocks. Lists use NSH's native `List` over plain arrays with stable keys; a custom
  `ReadonlyListSource` brought back a scroll bug (`461a23a`).

- A reader that runs for every visible folder must be bounded for the user's biggest folder: `~/coding`
  holds dozens of repositories, and the pill once read status plus 200 commits from each on every file
  write (about 280 s of daemon CPU a minute of writes). Coalesce file events, read only what is shown,
  gate on the app being visible, and pin the RPC count with a test (`features/git/dev/pill-reads.test.tsx`).

- Message IDs do not sort in transcript order: automation prompts are `msg_aut_*` (after every `msg_2…`)
  and a queued prompt keeps its admission ID. Order messages by their place in `timeline.messageIDs()`
  or the index, never by comparing IDs. The chat outline rail did, and its marked tick stuck on the
  prompt before the first automation prompt for the rest of the chat
  (`features/timeline/outline/model.ts`, `MessagesRailEntry.tsx` holds one).
- A notification has to name its audience, not just its event. A subagent is a session like any other
  to the daemon's push and the desktop's notifier, so each new attention source (the `needs_user` push,
  `32e31cc`, removed since: Attention is quiet) paged the user for a child until it read `parentID`. Route a child's attention to its
  root: a subagent has no `needs_user` tool or Work card, a permission or human-only form pages once under
  the root's name, a question goes to the parent agent ([notifications](docs/notifications.md)). Test a
  new push with a child and a root side by side.
- A session's Work card links come only from the agent's `edit_work_items` call. Reading a push or a
  `gh pr create` out of a shell result to link it for the agent (tried, then dropped) attributes a PR to
  every session on the branch: several sessions push to one branch and open pull requests side by side.
  The guidance tells the agent to add what it opens, push to and works on, and to keep the URLs out of its reply.
- OpenCode (2.5.1, 2.6.0) cannot hide a project: `project.update` has no `archived`, and only its sweep sets it.
  Hiding is Hoorse's `projects.hide` set; throwaway folders are the plugin's `temporary` mark
  ([data model](docs/data-model.md#plugin-storage)). The oc-plugin harness runs OpenCode with `HOME` set to its
  root and `TMPDIR` to `<root>/tmp`, so only a project under `<root>/tmp` is throwaway there: one at
  `<root>/x` sits in the home folder, whose own segments never count.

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
  agent's own background jobs. An idle subagent can be archived automatically, so the parent must
  watch long background gates itself.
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
- Restart a private native-smoke fixture after merging daemon changes: a surviving driver keeps
  its loaded plugin allowlist and can reject methods the rebuilt app uses.
- For Command Center QA, verify that typing works immediately on first open and that the initial
  rows appear; do not wait for the editor to settle before typing. See the
  [keyboard measurement recipe](docs/keyboard-shortcuts.md#command-center).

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

## Tests and local tooling

Use an ephemeral daemon and private home for Machine measurements. Sampling needs macOS, not the
installed Hoorse or OpenCode services. Match Activity Monitor totals within one refresh; its Memory
Used is independent of App Memory, Wired and Compressed, and % CPU for a process scales to one core.
Disk reads call `statfs` with the SDK's 64-bit-inode layout (`STATFS` in
`machine/darwin.ts`); Hoorse supports Apple silicon only, so there is no Intel symbol branch.

- Before building release artifacts, and after restoring or deleting shared source, delete the
  generated `packages/*/dist`, then run `bun run build:shared` and `bun run typecheck`: ordinary
  emits leave stale declarations that hide missing source.
- A fresh worktree needs `bun install --frozen-lockfile` before any test: the Bun preload needs
  `@ark/aot` to precompile ArkType types. Repeat the install after a rebase or merge before
  typecheck: stale `node_modules` can fail far from the change.
- After an NSH update, check that the app test cache still sees what a test opens: under
  `~/.cache/hoorse/test-results/obs/headless/`, a test that calls `open()` must list its `entries`, and `sourcePaths` must hold the
  app's files. It parses NSH's `✓ Bundled` lines and builds each entry with `Bun.build`, so a new line form or import form empties it.
- A hand-run `nsh test` in a worktree the gate has not built rebuilds the headless runner (55 s and 199
  CPU-seconds) and waits on cargo's lock beside a gate; measure a file's cost through the gate, or with
  `bun test` for Bun suites. An OpenCode start costs 1.1 CPU-seconds bare and 1.5 with the plugin, and
  nothing in its environment lowers that (six `OPENCODE_DISABLE_*` flags and Bun's transpile cache
  changed nothing), so a plugin e2e file's CPU is its boots: share one per file ([docs/testing.md](docs/testing.md#opencode-harness)).
  An AOT build of the same version is the one thing that does lower a boot
  ([docs/testing.md](docs/testing.md#tested-binary-cache)).
- `ci-test-shards.ts --here` builds the tests' environment from nothing (identity, private home, the tested
  OpenCode): a `HOORSE_TEST_OPENCODE_BIN` or any other variable set outside it never reaches the tests, and an A/B
  run through it measures the same binary twice. Stage the binary in the cache, or run `bun test` under your own
  `privateHome`.
- When checking foreground launcher shutdown, close a controlling PTY as well as sending signals
  directly. Closing it sends SIGHUP; a detached workspace group needs the launcher to forward it.
- In peer-access fixtures, give tool-call arguments to the fake model, not through a user prompt.
  A target ID in a fixture's user prompt JSON grants the access the test is meant to check.
  Use a synthetic wake when testing receipt recovery so the fixture does not reset the user quota.
  For a test that exercises an archived caller, stage its prompt before archive and wake it
  synthetically.
- Native fixtures load backend source live; do not edit it or replace the tested artifact during
  a run. Measure cold startup with an isolated, admitted fixture, not the installed app. Report
  loaded JS, heap and process RSS separately; reserved buffer space is not resident memory.
- For compact launch QA, open a chat to save it, exit the process, then start from the launcher.
  A deep link skips startup routing; warm wake only tests the live drawer. Observe resume before
  judging the drawer on wake.
- A screen fixture that uses a real tunnel needs `open(entry, { network: "live" })` and a
  disposable daemon. Otherwise NSH blocks the socket before the app can load its catalog.
- Screen fixtures must supply the normal root services their hooks use. Give each test a fresh query
  cache where used and clear it on teardown. Test empty selection and pending reads separately.
- A profile of "one older page" that scrolls with `app.scroll(list, -700)` measures the whole history:
  at the loaded start it chains page reads until the chat is exhausted (100 reads at 2000 messages: 62,407 ops,
  against 9 reads and 7,744 ops at 200; the same ~700 ops a page). Pace pages with `app.wheel` (headless
  only; 1 to 3 reads per trigger at 0 to 250 ms of read latency) on a manual clock, as
  `older-page-anchor.test.tsx` does. A page costs about 4k ops and 3k mount items at every depth reached.
- A page that lands moves the list's offset to hold the reader's place, and no scroll event reports that until the next
  frame. Anything that reads the offset right after a page (history-start pagination does) must know which progress it
  was read at (`metrics.offsetKey` in `agent-stream-view.tsx`); read as "the start", the old offset loads a page after
  every page. `older-page-chain.test.tsx` runs a host that answers at once (`SYNC_KEY` 0), which is what shows it.
- A stage between the message store and the list that walks the whole history per page costs the loaded depth on every
  landing (11 ms at 2000 messages, 1.7 at 200). Build it on `frontChange` and `madeInFront` (`core/model/prepend.ts`) and
  give it a work counter in `older-page-churn.test.ts`, which also holds every stage equal to a fresh pass over random
  chats cut anywhere. A stage that keeps something per row in a flat array or map still copies it per page (turn timing's
  map); that copy is most of what is left, about 2.4x from 200 to 2000.
- Pass no `--reporter` to a spec through `bun run t`: it reports the file failed even when every
  case passed ([caching](docs/caching.md)).
- After adding shared hooks, check complete module mocks and transitive host-store fixtures
  ([test doubles](docs/testing.md#test-doubles)). If inactive panels stay mounted, find controls by
  visible role and name, not test ID alone. After reload, wait for the visible toggle and read its
  expanded state before pressing it, so the test does not close a panel that restored open.
- A new-session test that needs an empty project picker must own a host with no projects: earlier
  tests can change a shared host's project catalog.
- For overlapping project edits, gate writes from two clients and inspect raw rows in the projected
  plugin list as well as the displayed name: folding can hide a leftover alias. Match the pinned
  OpenCode project-list shape; do not wrap a bare native array in a mock envelope. Hold the write
  reply, not the request, when proving that a delayed save cannot overwrite a later save.
- OpenCode caches a folder's Location per process, so a fixture that breaks a worktree's Git
  metadata must resolve that folder for the first time afterward, as the worktree-project specs do.
- Before waiting for a loader to disappear, wait for its view to mount.
- WebSocket delay fixtures must forward replies after release, including replies to requests still
  in flight when the held replies were flushed.
- In a synthetic event-gap fixture, wait until the proxy has dropped the last durable event the
  snapshot must recover before injecting the gap. A completed job and its final reply can arrive
  in different frames.
- Keep the fixture's URL hostname: substituting `127.0.0.1` for an allowed `localhost` origin can
  make a connected fixture look offline. Canonicalize private fixture paths before comparing native
  folder results: macOS `/tmp` resolves to `/private/tmp`.
- Save NSH `app.screenshot` captures under git-ignored `packages/app/artifacts/`, outside runner
  output cleanup. Copy retained evidence out before pruning the worktree. For compact sheets, assert
  they are in the viewport before capturing.
- `nsh test` selectors match a view where its transforms draw it, and only on screen. For a closed drawer or a sheet that
  still slides in, `viewStyle` and `layout` are `null` and `count` is 0, so a "not shown" check passes without having looked:
  open the drawer or let the sheet rest first. Keep a fixture's readouts outside the drawer. A view under a native animation can
  leave between two queries.
- For sidebar reading-position regressions, measure the same row relative to the scroll viewport.
  The absolute scroll offset can change when a remount brings in different history or row sizes.
  Drag the desktop scrollbar itself; transcript viewport input is not a substitute. Use a diagonal
  wheel gesture with real horizontal movement over both nested output and the plain transcript. A
  purely horizontal gesture misses arbitration triggered by a small vertical delta. Observe delivery
  or its effect before the next input. Cover Shift+Space at the upward history boundary.
- Flakes that wait on a real frame (fixed time windows, a paused clock freezing the frame that ends
  an opening, step counts that shift when rows measure late) reproduce by holding the frame's
  callbacks, not with machine load; see [determinism](docs/testing.md#determinism-and-evidence). A
  fixed date in a test on the real clock expires (a retention fixture; the Board refresh e2e's `since`, which the
  refresh rolls to today, broke the next day); inject a clock or derive the date from now.
- Tests that count requests to a fake server: stop it with `await server.stop()`, not `stop(true)`, before the next
  test installs its own, or a read left running falls back and is counted there. Bun also resends a GET by itself when
  a pooled connection drops; answer with `connection: close` so each count is one request.
- Full app e2e under heavy load produces "OpenCode version probe timed out" flakes. Judge the load
  before suspecting a commit, and rerun solo on a quieter machine.
- Agent shells may run Homebrew's bash 5.3; CI and the release script's tests run `/bin/bash` 3.2.
  Reproduce a shell bug with `/bin/bash`: under Bun (SIGPIPE ignored), 3.2 keeps a line it could
  not write and prints it into every later `$(...)`, which has turned a recursive helper into
  endless recursion. Bun's test timeout closes a child's pipes and sends SIGTERM to that PID only;
  `bun test --parallel` gives each worker its own process group.
- Bun rejects `test.only` when `CI` is set, and child test processes inherit it; select the case with
  `-t`. Bun's `os.homedir()` ignores a runtime `HOME` change, so test home-relative policy against
  the real `homedir()`.
- Under `git bisect run`, clear `GIT_DIR`, `GIT_WORK_TREE` and `GIT_INDEX_FILE` before fixtures
  initialize repositories: an inherited `GIT_DIR` once sent fixture commands into the real repo.
- OpenCode's `message.list` returns newest first. If composer cases share a model request log,
  count only requests for the current case's prompt. Account for built-in skills such as
  `opencode` and `report` before asserting which entries are custom.
- `String.replace` interprets replacement patterns such as `$&`, `$1` when a group exists, and
  `$$`. Use a function replacer to insert user text literally.
- The app's chat cache envelope belongs to its build: the first launch after installing another
  variant discards it and snapshots the host again. Give each variant of a phone A/B a warm-up
  launch before the measured one.
- The host Settings fixtures read OpenCode's version through `/api/info`. Daemon tests send
  the removed service requests over a test socket and expect `unsupported`.
- Follow [QA](docs/qa.md) for evidence at the native and installed-artifact boundaries. Screenshots
  do not demonstrate gestures, keyboard handling or first paint. Reload to prove persistence;
  count requests and response bytes in resume QA.
- Keep network-failure work in isolated fixtures; [ad-hoc testing](docs/ad-hoc-daemon-testing.md)
  owns service isolation.
- The app job's script tests (`sh scripts/test-scripts.sh` in `packages/app`) hold ratchets no feature test runs: the
  count of legacy radii in `scripts/radius.test.mjs` may only fall, so new code takes a role token (`control`,
  `container`, `small`, `round`). Run them before handing a branch over; a branch's own gate can pass without them.
- A `*.screens.test.*` file needs a real platform: headless `nsh test` fails with "a screenshot needs a real
  platform". Through `rb.sh`, use `nsh test --target web --browser` with Playwright's
  `~/Library/Caches/ms-playwright/chromium_headless_shell-<n>/chrome-headless-shell-mac-arm64/chrome-headless-shell`, or
  `--target macos` (a GUI slot). The web target refuses `platform: "android"` and `"ios"`: draw a phone frame with
  the default platform at 390×844. Create the `artifacts/<dir>` the test saves to first (git-ignored, so not mirrored, and
  `screenshot` does not create it) and `--pull` the frames. Compare two trees' frames byte for byte, then with `readPng`
  (`features/timeline/dev/png.ts`).
- Run `sh .githooks/scrub-guard.sh --base auto --head HEAD` and `node --test scripts/radius.test.mjs` (in `packages/app`)
  before a gate. The first rejects a machine's name in STATUS, and the second fails when a change removes a legacy radius without
  lowering its count (2026-12-23: two gate runs lost).

## Devices

- Never put a device into Do Not Disturb.
- On a physical Android phone, wireless debugging's displayed port changes whenever debugging is
  enabled. `adb mdns services` can miss it; `dns-sd -L <instance> _adb-tls-connect._tcp local.`
  gives its `host:port` while both are on the LAN. An app launched on a locked phone starts its
  JavaScript behind the lock screen but doesn't connect until it is unlocked. Mobile data disables
  wireless debugging: use USB or ask rather than retrying a stale port. When `adb connect` fails
  while `nc` reaches the advertised port, and keeps failing after the owner re-approves debugging,
  the phone has dropped this Mac's pairing: ask for a pairing code, find the pairing port with
  `adb mdns services` or `dns-sd -B _adb-tls-pairing._tcp local.`, and run
  `adb pair <ip>:<port> <code>` while the dialog stays open. Samsung Auto Blocker turns itself back
  on about every 30 minutes and cuts ADB; its owner turns it off by hand, so plan phone steps as
  short bursts and never change it yourself.
- Launch apps with `am start -n <package>/<activity>`, never `adb shell monkey`: `monkey` turns the
  phone's auto-rotate back on. On Android 12+, the system backs a launcher-started root task into
  the background, but a direct `am start -n` can finish it. NSH's
  [`hoorse-android-task`](packages/app/native/hoorse-android-task/Cargo.toml) calls `moveTaskToBack`
  for unconsumed Back so the task keeps its state.
- If wireless adb reports "No route to host" while `nc` reaches the same port, check macOS Local
  Network permission: ask the owner to clear stacked alerts and grant access, then start a fresh adb
  server. Don't kill a shared server while another agent holds a device. Use a free private port,
  for example `adb -P 5038 start-server`, a few seconds' wait, then `adb -P 5038 connect <ip>:<port>`. Pass the port with `-P`:
  `ANDROID_ADB_SERVER_PORT` failed with a protocol fault (2026-12-23).
- Typing into a form over adb: hide the keyboard before tapping the next field (`KEYCODE_BACK` only
  while `dumpsys input_method` shows `mInputShown=true`). A tap under the keyboard lands on a key, and
  the next `input text` goes into the previous field; that once put a secret into a visible field.
  `uiautomator dump` can return the notification shade instead of the app, and fails with "could not
  get idle state" while Hoorse animates a running session; take coordinates from a screenshot then.
- Recording on a personal phone: record into `/data/local/tmp`, never `/sdcard`, so nothing reaches
  the Gallery; delete each file right after the pull, and delete the raw videos on the Mac once the
  frame timings are extracted, keeping a few still frames. Heads-up notifications cover the top of the
  screen and land in captures: never tap there while one shows, and delete any capture that holds one.
- Agents share a physical phone through a lock file. A launcher or NSH in front means the phone
  is free; a call, Hoorse or any other app in front means its owner is using it, so wait. Press Home
  at the end of each run, unless told to stop; then send no more input.
- On a physical iPad, drive it only for QA you were asked to do. No UI driver survives for it;
  enabling UI Automation needs the owner's Touch ID. With an XCUITest driver, set its target before
  querying a different app (a query against a background target can end the run) and remove the
  temporary runner after QA. XCTest coordinate offsets start at the app window's origin; resizing an
  iPad simulator window makes accessibility frames global while offsets stay window-relative. Verify
  the draft is empty after clearing; use the native Select All editing menu for a multiline fixture.
- If every host times out on the iPad, check VPN connectivity from a Mac (for example `tailscale
  ping <iPad>`). A VPN has stalled while its app still showed Connected; don't diagnose that as app
  transport failure.
- App storage copies contain saved host passwords. Keep them private and delete them after
  inspection. Don't reset all storage to clear a session-cache problem.
- For background/resume diagnosis, record Activity or root identity as well as PID: an Activity can
  be replaced inside the same process. Use the [daemon deploy recovery check](UPDATE.md#deploy-a-daemon)
  and [timeline synchronization](docs/timeline-sync.md#resuming-after-a-disconnect) for logical leases
  versus wire-subscription lifetime.
- [Android](docs/android.md) owns dev routing and isolated app storage; the [app guide](packages/app/AGENTS.md)
  points to the mobile build and QA contract; [UPDATE.md](UPDATE.md) owns installs and profile renewal.

## Release and deploy

[UPDATE.md](UPDATE.md) owns artifacts, service setup, shutdown, rollback and installation;
[STATUS.md](STATUS.md) owns the remaining release gates. Nothing in this repo
uploads or publishes. Every release runs as Hoorse Beta first, from the final tree, before production
ships ([Hoorse Beta](UPDATE.md#hoorse-beta)).

- Stage release kits, seals and RC archives in a folder outside the repo and outside `~/.cache`
  (a cache can be wiped whole), and keep a second copy of kits and rollback builds elsewhere
  ([build](UPDATE.md#build)). Commit before pausing.
- Run each deploy window as a one-shot launchd job in the target Mac's GUI session, so it has the GUI
  session, survives an SSH drop and rolls itself back. When a window stops the agent's own host, start
  it from another machine. Dry-run every window, refresh and rollback until it passes on an idle host
  before applying it. Follow [plugin checkout](UPDATE.md#plugin-checkout) for Location activation
  before testing plugin RPCs after a restart. Check OpenCode's `opencode-pty` helper, not retired
  Hoorse terminals.
- Build from the frozen merged head after the gate, or in parallel on a different machine. A same-SHA
  rebuild does not replace or require a new gate; a new SHA needs new artifacts and its own gate.
  Install only after that exact head passes CI and independent review.
- Restage a new RC or same-version rebuild after a machine's window. If the plugin, cc-proxy and
  OpenCode are unchanged, do a Hoorse-only refresh on the same OpenCode PID; don't stop OpenCode a
  second time.
- An OpenCode version bump needs the companion plugin's byte-for-byte version snapshot and test
  binary too. The daemon bridge uses the plugin's native account fixture; leaving the old pin can
  exercise the older binary there even when Hoorse's harness has moved.
- Before a bump, run the plugin e2e and bridge tests on the unchanged tree against the official new
  binary. Upstream behavior changes show up there and not in release notes: 2.6.5's durable doorbell
  silently stopped the plugin's admit-then-wake writes from waking idle sessions.
- `launchctl bootout` returns before the label is gone: poll `launchctl print` until it fails.
- A launchd service that runs a new binary path (an AOT OpenCode build, a compiled daemon) needs a Full Disk Access
  grant on that exact path before its switch. macOS keys privacy grants by the binary's path and signature; without
  the grant, a shell the service starts waits on a prompt nobody sees on a headless Mac. Run the service from one fixed
  regular file, never a symlink, so one grant covers every later build with the same signing identity. A launchd job
  cannot read the system `TCC.db` ("authorization denied"): check the grant over SSH before the window, and after the
  switch run one real shell command through the service.
- A GUI launchd job's environment check must allow launchd-supplied `OSLogRateLimit`, `SHELL`,
  `SSH_AUTH_SOCK`, `TMPDIR` and `XPC_*` entries when present.
- `cc-proxy doctor` can fail before a window starts. Record its result before the stop and block
  only on a new failure.
- Run the release's device performance checks on a build before the RC; a device pass after CI and
  the builds costs another RC for each regression it finds.
- OpenCode's own updater replaces the binary on disk under a running service. Read the running
  version, not the file, when planning a window ([Upgrade OpenCode](UPDATE.md#upgrade-opencode)).
- A deploy kit's guard blocks on any second process of the installed OpenCode binary, whatever its
  config, such as a CI gate's short-lived e2e server. Retry once it is gone; never kill a server you
  do not own.
- A desktop-owned daemon stops when Hoorse.app quits. A host that must keep its daemon through app
  quits runs a CLI-started daemon (`hoorse daemon start`, app attached), which survives until the
  machine reboots, or the launchd service ([UPDATE.md](UPDATE.md#deploy-a-daemon)).

## Tooling gotchas

- On macOS, `git status` spends most of its CPU in its own index preload threads, so the daemon's quiet reads and
  the plugin's git reads pass `core.preloadIndex=false`. Count CPU with the children's (`/usr/bin/time`), not the
  wall time, which barely moves.
- The test OpenCode runs `serve --stdio`, so the plugin is not the service owner there and its owner-only timers
  (the archive and peer sweeps) never run. Measure them with the role forced for the run.
- `bun run knip` skips `packages/app` unless `nsh check` has written `.nsh/tsconfig.json`, so an unused app export
  passes. Run `nsh check` first, in the same `rb.sh` command.
- `Bun.JSONL.parse` skips a malformed or partial line where `JSON.parse` throws. Keep `JSON.parse` where a corrupt
  line must fail the test, such as a call log behind a "never called" assertion.
- `rb.sh --pull <path>` resolves the path from the command's directory, not the worktree root. Run from
  `packages/app` and pull `artifacts/x.png`. A wrong path fails rsync and makes `rb.sh` exit 1 after the
  tests passed.
- `rb.sh` runs its command as argv: `rb.sh -- 'a && b'` looks for a program named `a && b` and exits 127. Wrap a
  compound command in `sh -c '…'`, and start it with `nsh check || exit 1;` rather than `nsh check && for …; exit $fail`,
  which exits 0 after a failed check. `nsh test` takes one path per call.
- Single-quote the command you give `rb.sh`. In double quotes your own shell expands `$f` first, so a
  `for f in …; do nsh test $f` loop ran a bare `nsh test`, the app's whole headless suite, in every pass, and its
  `| tail` hid that for 37 minutes while the run held a slot. Pass `--timeout` (900 s for a test set) and name every
  test file.
- A squash merge gives a branch's commits new patch IDs, so `git cherry` and `git log --cherry` list them as missing
  from a release that has them. Check a commit by its content: look for its added lines in the release.
- An NSH release tag can be older than the nightly you pin: `v0.10.1` was a version bump on a base 196 commits behind
  the pinned nightly. Compare by commit (`gh api repos/longbridge/nsh/compare/<pinned>...<tag>`) before calling a
  release newer, and tell the maintainer what moving to it drops.
- The stash list is shared by every worktree of a repository, and `git stash push -- <path>` with
  nothing to stash creates no entry, so a following `git stash pop` applies another agent's stash.
  **Never use `git stash`** in agent work: commit, write a patch (`git diff > file.patch`), or leave
  the change in the worktree. To test a file at `HEAD`, check it out in a separate worktree.
- `git worktree add -b <branch> <path> origin/main` leaves the branch tracking `origin/main`. Run
  `git branch --unset-upstream` before the first push so a bare `git push` cannot target main.
- A daemon directory search on macOS must not open `~/Desktop`, `~/Documents` or `~/Downloads`: the system asks the
  user, nobody answers on a headless host, and every search behind the prompt answers empty at its 2 s deadline (Add
  project then showed no folders and sent a typed `~/path` raw). Bun 1.4.5's `fs.realpath` opens its path (it fails on a
  mode-000 folder; 1.5.0 does not), so `resolveExistingPaths` resolves an excluded folder's parent, never the folder.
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
- Run `ci-local.ts` with the NSH build `packages/app/nsh.lock` pins on `PATH` and `NSH_HOME` set: source that
  side-by-side build's `env.sh` first. From a shell with only the global CLI, its install job fails at `nsh check`
  ("nsh.json asks for nsh-extra 0.10.1, but … this app builds with nsh 0.10.0") before any test runs.
- Run `bun scripts/ci-local.ts` bare: it takes the gate and a heavy slot itself. Under `lockf` on a
  heavy slot it exits 75 without testing while another run holds the gate
  ([caching](docs/caching.md)). To wait for a quiet machine, loop on the load average instead.
  `--only` exits 1 with `result: incomplete` even when the selected jobs pass, so read the job lines.
- The Trustme builds (the release-bundle check, the Trustme web build) run in a copy of the app folder with Trustme's
  `nsh.json` (`trustme/web/trustme-app.mjs`); do not build them by swapping `packages/app/nsh.json` in place and
  guarding it with a lock: the swap showed Trustme's manifest to the sweep and the script checks, and the lock made
  them take turns (the gate gained 10-40 s). rb.sh must not mirror the gate tree while a job runs (rsync races
  the jobs, exit 23): mirror a twin worktree (`twinTree` in `scripts/ci-sweep-shards.ts`).
- After changing a dependency patch, reinstall the patched package. Invalidate any runner cache that
  prebundles it; cache keys may not track patch bodies
  ([dependency patches](docs/development.md#dependency-patches)). Use `nsh test` for the app.
- `Bun.write(path, data, { mode })` creates missing parent folders, where `fs.writeFile` fails with ENOENT. Bun 1.5.0
  applies `mode`; an earlier 1.5 build created the file 0644. Keep `writeFile` (or
  `createPrivateFileExclusive`) for every private file: the CLI client id, key files and an OpenCode registration (the
  daemon refuses one that is not private). The `org-bun` swaps lost the mode on the client id and on two fixtures, and
  only one fixture's test failed.
- `rb.sh` holds a run back on a host with under 6 GiB of free memory while another run is on it ("skipping it"), so a
  short job can queue for half an hour on a busy night. `RB_MEMMIN=0` lifts the floor; it protects the other lanes' runs,
  so ask first.
- `bun run lint` (Bun lint) prints nothing on success. It runs type-aware and types each file with a `tsconfig.json`:
  the root `tsconfig.json` lists the files no package config includes (`scripts/`, `test-utils/`, `trustme/`, the
  tests the cli, client and protocol configs exclude) and extends the tests config, so Bun's types and strictness are
  there. Lint typed through the old root config (no `types`, no strictness) reported 15 problems that are not there and
  let `--fix` strip a `!` the code needs (`Bun.which("x")!`), so check the root config first when a type rule
  disagrees with the editor.
- Bun 1.5: `expect(p).rejects`, `.resolves` and `toThrow` on an async function return a promise. `await` each one: an
  unawaited one can settle after its test ends, and its failure lands in another test or in none. The type-aware
  `no-floating-promises` flags an unawaited `.rejects`/`.resolves`, but not `expect(asyncFn).toThrow()`, which Bun's
  types still type as `void`: look for an `expect(` line that starts without `await`. The oc-plugin's 1.4.4 types
  return `void` for all of them, so its lint (type-aware, with `@types/bun` 1.4.4) switches `await-thenable` off for
  the whole package: Bun lint's `overrides` do not reach type-aware rules, so a tests-only override has no effect. Keep
  every such `await` in the plugin's tests, and read a source `await` of a non-promise by eye.
- `await` every `app.host.send(...)` in an app test. Without it the next step can take the app first, and the event arrives only when that
  step gives up: a `waitFor` then fails after its full timeout, in about 1 of 60 reconnects on a busy Mac.
- The oc-plugin keeps `@types/bun` 1.4.4 (the embedded Bun's surface), so its type-aware lint types a source file
  against that surface. A fake of the wide `Plugin.Context` is `standIn<Plugin.Context>({...})` from
  `test-utils/stand-in.ts` (names checked, values not), the one place a cast is disabled for it.
- Benchmarking a source start under two Bun versions: Bun keeps one transpile-cache entry per file, so the versions
  replace each other's entry and every start re-transpiles (+100 ms of CPU: the launcher read 180 ms instead of
  80). Give each version its own `BUN_RUNTIME_TRANSPILER_CACHE_PATH` ([process-start.ts](scripts/bench/process-start.ts)).
  A wait4 peak RSS of a launcher that ends in `exec` is the next program's: stop it before the exec to read the launcher's own.
- `bun fmt` on a 100 KB+ file once truncated it, so edit large files by hand and check the size.
- An AOT binary ignores `.env` and bunfig, so a service gets settings such as `BUN_CONFIG_CONNECT_ATTEMPT_DELAY_MS=0`
  from its launchd plist.
- Use the [CI Bun](docs/development.md#prerequisites) for release builds. NSH's
  `package-mobile.sh` falls back to a JDK 21 in `~/Library/Java/JavaVirtualMachines` if `JAVA_HOME` is
  unset and one is installed. Push build glue reads `ANDROID_HOME`, then `ANDROID_SDK_ROOT`, then
  `~/Library/Android/sdk`. Follow [app setup](packages/app/AGENTS.md) for Firebase inputs; reference
  provisioned config rather than copying it into worktrees.
- Check config against the target daemon version: older strict builds can reject new keys. Stage
  key additions while stopped and restore the old config on rollback. For a staged JSON value, use
  `plutil -extract`, not `plutil -lint`; this does not replace validating with the target release.
- For timing-sensitive QA, prefer hardware or accessibility presses: `cua-driver` pixel clicks and
  drags through 0.73.7 can put a click-group ID in the `CGEvent` timestamp
  ([trycua/cua#7292](https://github.com/trycua/cua/issues/7292)).

## Trustme

- OpenCode applies a model declared under `providers.<id>.models` after plugin transforms and reloads
  `opencode.json` within seconds, so a running instance takes a new model with no restart and the plugin's model list
  doesn't gate it. A `model.list` reply carries each provider's settings, API key included: never print it.
- Trustme's `bootstrap.ts` writes `opencode.json` from the checkout's generator (`trustme/instance/config.ts`), so an
  entry added to the live config by hand is gone after the next bootstrap: the 2.6.6 upgrade dropped Helium that way
  (2026-12-20). Put a model or setting in the generator of the line the checkout runs.
- OpenCode puts a plugin's tool in Code Mode (`execute`) unless it sets `codemode: false`, and Trustme's agents have no `execute`. Two dozen of
  its tools were unreachable that way while every test passed: the fake model can call a tool it was never offered. Check the tools in the
  model's request (`model.requests[].body`), as `files.harness.test.ts` does.
- The gate skips `sandbox.harness.test.ts`'s first test, which needs a real smolvm. Run it on a Mac that has one (`TRUSTME_SMOLVM=<path>`)
  before a Trustme deploy: in 0.1.8 it alone found that `webfetch` failed on every public page.
- OpenCode's built-in tool input repair (`opencode.tool.input.repair`, 2.6.x) parses a stringified object or array
  argument before the tool runs, but the stored tool part keeps the model's raw input. The tool sees the parsed value;
  code that replays stored tool input (GenUI's `applySpecCall` and `widgetBefore`) has to parse it the same way.
- `package-macos.sh --beta` and `--trustme` swap `packages/app/nsh.json` in place for the length of the build (restored on exit), and an `nsh test` that starts then bundles Trustme's palette (a colour test sees `#eceae6`, a theme that is not the saved one). Do not run a packaging build and a hand-run `nsh test` in one checkout. The gate's Trustme builds use a copy and are not affected ([docs/testing.md](docs/testing.md)).

- NSH's web app module cannot register a service worker (`navigator.serviceWorker.register` throws
  `InvalidStateError`); keep registration in an external deferred script injected into `index.html`
  (`/trustme-pwa.js`), not in the app bundle.
- On the Trustme web shell, keep browser E2EE on `/ws/e2ee` with `nobleE2eePrimitives`; report before any
  plaintext fallback. The bootstrap host saves the page's own origin as `ws(s)://<host>/ws`, no pairing or
  password behind Access.
- No `android.manifestPlaceholders` in a crate's manifest meta-data: `nsh test --target android`'s shared test host reads no
  app's `nsh.json`, leaves them empty and `aapt2` fails every `device-test.sh android` run (2026-12-16). NSH has no
  default for a placeholder and rejects `tools:replace`; a channel selects resources by listing an AAR of the same
  resource names first in its manifest's `android.libraries` (an app's library wins over a crate's): Trustme's
  `trustme-push-res.aar` over `ext/hoorse-push`'s `hoorse-push-res.aar`. `HoorsePush.java` reads the resource ids from
  meta-data instead of hardcoding a colour. Rebuild the AARs (`build-res.sh`) and `hoorse-push-glue.jar` after changing them.
- Trustme Android install-over must compare the installed APK's signing certificate first (never uninstall on
  mismatch; ask the manager). The package script refuses mismatches, and iOS device builds are never installed
  by the script.
- `packages/app/src/trustme/index.ts` is imported by `ui/tokens.ts`: nothing it imports statically may import
  `../../ui` (load UI with `import()`), or the app crashes at start with "Cannot access … before initialization".
  `trustme/web/web.test.ts` catches it; run it after every Trustme merge.
- Trustme screens read agents through one store, `trustmeAgents(host)`, typed `AgentView` (`agents/types.ts`); don't
  add a second `trustme.agents.list` reader.
- OpenCode has no automation update route: a schedule edit creates a replacement and removes the old one, and
  removes the replacement again if that fails (`schedules/rpc.ts`). Keep that order.
- A `Scroll` that holds a text field and the control that acts on it sets `keyboardShouldPersistTaps="handled"`, as
  `BottomSheetScroll` does: without it, on Android the first tap while the keyboard is up only closes the keyboard.
- A Trustme build's built-in host is the only row for its server: `HostRegistry` drops any other saved row with that
  serverId (with its password) and loads the built-in row first.
- Trustme never says Hoorse: a text a Trustme build can show takes `APP_NAME` (`core/native/app-channel.ts`), and
  `scripts/check-release-bundle.mjs` fails a Trustme bundle with the word (`scripts/trustme-words.mjs` lists the strings
  no Trustme screen shows). Tests resolve `#trustme` to off.ts, so only the built bundle can check this.
- On NSH's web target a WebView page that calls `document.open/write` loads again, and the player hands it a new
  bridge port and closes the old one; the page's `window.nsh.postMessage` then reaches nothing. The GenUI widget frame
  does this, so on the web it loads by URL instead and posts tagged messages to the player's page itself (WidgetCard).
  Native bridges survive it. A URL web view needs an http(s) host its grant allows (no data: or blob: page), and a test
  reads only the environment variables `capabilities.process.env` grants.
- The Trustme Dashboard badge, the cards and the sidebar rows count "needs you" from the daemon's per-agent
  `activity.needsYou` (`needsYouTotal`), not from the Inbox's live items, so they agree.
- The root oxlint and oxfmt configs ignore `packages/app/**` and the app has no lint of its own: `nsh check` and the
  app tests are its only gate. Format app files at 120 columns like their neighbours.

## Testing

- What the platform draws or decodes needs the platform: image conversion passed on the web target and gave empty
  pictures on the Mac. `nsh test --target macos --headless <file>` runs real AppKit with no window on screen.
- A script that fills the Mac's clipboard with several files must stay alive about 1.5 s after `writeObjects`, or later
  items lose their `public.file-url` and the paste looks like a Hoorse bug.
- A test draft typed into the installed beta comes back at its next launch. Clear it before you quit.
- `nsh test --target web` takes only desktop platforms, so a phone-width frame is `platform: "macos"` at
  390 pt: the compact layout follows the width. A build host may have no Chrome; pass `--browser` a Playwright
  `chrome-headless-shell`.
- NSH's `ref.reveal` is dropped, not queued, while its view is hidden (wait for the scroll view's `onLayout` to
  report a width), and it animates on AppKit with Reduce Motion on, so pass `animated: !reduceMotion()`. Headless
  applies it at once: test the motion by spying on the call (`features/panel/dev/RevealEntry.tsx`).
- A user's own scroll in NSH is `onScrollDragStart` or `onWheel`; `reveal` fires neither, only `onScroll`. The
  `app.wheel` test step runs headless, on Windows and on Android, not on a Mac target.
- A `--target macos` test scrolls a cut target into view before it hovers or presses it, which looks like the app
  scrolled. A headless run does not, and a press on a covered target fails there. Text is wider headless than on
  AppKit, so a strip that overflows headless may barely overflow natively.

## Where else to look

Keep reports and evidence outside checkouts ([AGENTS.md](CLAUDE.md) says where) and copy evidence
out of worktrees before pruning them. [docs/nsh-upstream-issues.md](docs/nsh-upstream-issues.md)
lists the NSH issues Hoorse waits on.
