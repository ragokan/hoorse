# AGENTS.md

Hoorse monitors and controls OpenCode sessions from your phone, tablet and desktop. Your code stays on your machine. See [product](docs/product.md).

**Runtime:** OpenCode V2 only, extended by hoorse-oc-plugin (oc-plugin), in `packages/oc-plugin`. The installed CLI is `hoorse`, workspace packages use `@hoorse/*`, and environment variables use `HOORSE_*`. [UPDATE.md](UPDATE.md#installed-identities) owns permanent installation identities.

**Picking the work up?** Read [STATUS.md](STATUS.md) for where things stand and what comes next, then [MEMORY.md](MEMORY.md) for working agreements and the gotchas earlier sessions hit. Read [UPDATE.md](UPDATE.md) only when you build, sign, install or release. When you finish a task, update STATUS and MEMORY (and UPDATE.md when the release process changes), and add user-facing changes to [CHANGELOG.md](CHANGELOG.md). Then clean up what the task left behind (worktrees, build mirrors, temp files, servers, old reports), following `~/.config/hoorse/CLEANUP.md` on the maintainer's machines.

Research reports, plans and QA evidence do not live in this repo: keep them outside the checkout and cite them by absolute path. Machine, device and account notes that name real hosts, addresses or people stay out of the repo too; local machine notes live in `~/.config/hoorse/machines.md`.

## Repository map

This is a workspace monorepo:

- `packages/protocol` — Wire schemas, codecs and the OpenCode version contract
- `packages/client` — The daemon client shared by the app, the CLI and tests
- `packages/server` — Hoorse daemon: OpenCode tunnel, files, push and problem log
- `packages/app` — The Hoorse app (NSH on macOS, iOS and Android; its own toolchain and install, not a root workspace)
- `packages/cli` — Hoorse daemon administration
- `packages/oc-plugin` — [oc-plugin](packages/oc-plugin/README.md), the OpenCode plugin (package `hoorse-oc-plugin`): it works in any OpenCode without Hoorse and never imports it; [consumption and runtime contract](docs/opencode.md#config-and-plugin)

## Docs

`docs/` is the source of truth for system-level and process-level knowledge. **"The docs", "check the docs", or "check the X docs" always mean this directory — not the web.** Look here before fetching anything online; the docs capture gotchas and conventions you cannot derive from the code or external sources.

At the start of non-trivial work, list `docs/` and skim anything relevant to the task.

- [product](docs/product.md): what Hoorse is and for whom
- [architecture](docs/architecture.md): who owns what, package boundaries, transport
- [agent-lifecycle](docs/agent-lifecycle.md): sessions, subagents, delegation, archive
- [history](docs/history.md): History filters, selection, bulk actions
- [data-model](docs/data-model.md): OpenCode DB, plugin storage, daemon files
- [glossary](docs/glossary.md): the names we use
- [coding-standards](docs/coding-standards.md): code rules and where a new feature goes
- [design](docs/design.md): tokens, buttons, density, what's forbidden
- [forms](docs/forms.md): form models and shared controls
- [hover](docs/hover.md): hover boundaries and floating gaps
- [floating-panels](docs/floating-panels.md): popovers, sheets, keyboard and safe areas
- [composer-triggers](docs/composer-triggers.md): `@`, `$` and `/` in the composer
- [keyboard-shortcuts](docs/keyboard-shortcuts.md): bindings and focus ownership
- [menus](docs/menus.md): the menu engine, popover or sheet, submenus
- [machine](docs/machine.md): the Machine tab
- [notifications](docs/notifications.md): push, taps, desktop delivery, presence
- [file-icons](docs/file-icons.md): file explorer icons
- [opencode](docs/opencode.md): installed OpenCode, version rule, service modes, config, plugin
- [development](docs/development.md): dev daemon, dev home, shared builds, profiling
- [diagnostics-log](docs/diagnostics-log.md): the daemon's problem log
- [protocol-compatibility](docs/protocol-compatibility.md): the same-release rule, RPC names, gap recovery
- [protocol-validation](docs/protocol-validation.md): precompiled ArkType and schema purity
- [connected-hosts](docs/connected-hosts.md): routes, encryption, saved hosts, reconnect
- [permissions](docs/permissions.md): surface permissions and tool authority
- [accounts](docs/accounts.md): cc-proxy Claude accounts and pools
- [mcp-servers](docs/mcp-servers.md): MCP definitions and folder toggles
- [agent-stream-performance](docs/agent-stream-performance.md): stream rendering cost
- [running-indicators](docs/running-indicators.md): loaders, rings, shimmer and frame cost
- [agent-stream-disclosure](docs/agent-stream-disclosure.md): timeline disclosure and scroll ownership
- [timeline-sync](docs/timeline-sync.md): message sources, snapshots, paging
- [markdown-renderer](docs/markdown-renderer.md): the shared Markdown engine
- [file-observation](docs/file-observation.md): VCS reads and conflicts
- [testing](docs/testing.md): runners, OpenCode harness, fake model, CI and the gate
- [caching](docs/caching.md): shared caches, heavy slots, `bun run t`
- [qa](docs/qa.md): the evidence bar for pull requests
- [mobile-panels](docs/mobile-panels.md): compact gestures, Back, retained panels
- [side-panel](docs/side-panel.md): folder and session panels
- [work-card](docs/work-card.md): the Work card
- [board](docs/board.md): the Board and its GitHub reads
- [ad-hoc-daemon-testing](docs/ad-hoc-daemon-testing.md): kept-service fixtures
- [android](docs/android.md): packaging, Back, permissions, worktree routing
- [packages/app/AGENTS](packages/app/AGENTS.md): the NSH app's commands, hard rules and packaging
- [nsh-upstream-issues](docs/nsh-upstream-issues.md): NSH issues and our workarounds
- [security](docs/security.md): admission, route allowlist, private files, tickets
- [trustme](docs/trustme.md): Trustme, the household build

### Writing docs

- **Integrate, don't append.** Find the doc that owns the subject and rewrite the part that is now wrong. The standard failure is finishing a task and adding a paragraph to the bottom of the closest-looking doc; ten tasks later the doc is a pile of paragraphs in discovery order.
- **Don't document logic.** Prose that restates code drifts from the code and loses. Write down what the code can't tell you: why something is shaped the way it is, the gotcha that cost an afternoon, conventions nothing enforces, constraints that span packages or versions. If a reader could get it in two minutes by opening the file, cut it.
- **One fact, one doc.** Every other mention is a link. If you are about to write the same paragraph in two docs, one of them is a link.
- **Respect the layers.** This file names things and links out. Activity docs like `docs/qa.md` and `docs/testing.md` set the bar for a kind of work. Subject docs like `docs/design.md` own one thing completely. A layer never re-explains the one below it.
- **One subject per doc.** If the subject doesn't fit in a sentence, split the doc. A section per provider, vendor, or platform is a table plus one worked example.
- **Delete.** Obsolete sections go. Prefer a `packages/app/src/thing.ts:120` reference over a pasted block.
- **New doc?** Add a line to the list above and link it from the docs that should send readers there.
- Code-level facts belong in comments next to the code, not here.

### Doc voice

Plain and short. Second person. State the rule, then the reason when the reason isn't obvious. Match the doc you're editing.

Do not:

- Write a sentence to land a point. "It's not X, it's Y", "That's not a Z, that's a W", and every other setup-and-punchline shape.
- Add a clause that only asserts importance: "and that matters", "which is what keeps it working", "this is critical".
- Use "honest", "robust", "seamless", "powerful", "simply", "just", "delightful".
- Restate something you already said, in different words, for emphasis.
- Hedge with "generally", "typically", or "you may want to" when the answer is "do this".
- Clear your throat: "It's worth noting that", "In order to", "This section covers".

## Quick start

From the repository root, set the private home in each dev shell:

```bash
export HOORSE_HOME="$PWD/.dev-home/hoorse-home"
bun run dev                          # Start the dev daemon
# The app is packages/app (NSH): `nsh check`, `nsh build`, `nsh test` there; `nsh run` opens a
# window, so agents run it only when asked (packages/app/AGENTS.md).
bun run cli -- daemon status         # Check daemon status
bun run typecheck                    # Always run after changes
bun run lint                         # Always run after changes
bun run t -- <test files>            # Run test files with CI's runners and environment
bun run format                       # Format with bun fmt
bun run format:check                 # Check formatting without writing
```

Dev launchers honor a nonempty inherited `HOORSE_HOME`; an empty or unset value falls back to the checkout's `.dev-home/hoorse-home`. Agent shells can inherit the installed home. Check the home before using a launcher or `bun run cli`; see [development](docs/development.md#hoorse_home) and [isolated testing](docs/testing.md#opencode-harness). Production-style CLI daemons use `~/.hoorse` on port `3737`; Hoorse Beta uses `~/.hoorse-beta` on `3738`.

**Builds, checks and tests run through the build-runner script, `rb.sh`, which lives outside the repo** (`RB_SH` points to it; set it in `~/.config/hoorse/devices.env`, see [host and device settings](docs/development.md#host-and-device-settings)). It mirrors the worktree to a free build host and runs the command there: `rb.sh [--host <h>] [--pull <path>]... [--] <command…>`. `RB_NSH` selects the NSH CLI; use the build that matches `packages/app/nsh.lock`. Never wrap it in a login shell: the profile can put another NSH first. Without it, run the commands on this page directly on a machine you can spare.

For an APK, build it with the NSH app's packaging (`packages/app/scripts/package-mobile.sh android --no-install`). It needs a Firebase config and a release key; see [UPDATE.md](UPDATE.md#android) and packages/app/AGENTS.md.

See [docs/development.md](docs/development.md) for full setup, build sync requirements, and debugging.

## Critical rules

- **Never restart installed daemons or OpenCode without applicable user authorization.** Follow [deployment execution](UPDATE.md#deployment-execution).
- **NEVER assume a timeout means the service needs restarting** — timeouts can be transient.
- **NEVER run bare `opencode` for a test or probe** — use `test-utils/opencode.ts` and its cached test binary with private state. Do not point tests at the user's service or credentials.
- **NEVER add account-auth prerequisites to tests** — use the fake model or isolated broker fixtures; admission/policy tests still exercise their own boundary.
- **Before changing app routes, startup routing, or session and folder navigation, follow the existing route shape in `packages/app/src/app/navigation/`.**
- **NEVER run the full test suite locally.** The test suites are heavy and will freeze the machine, especially if multiple agents run them in parallel. Rules:
  - On a machine that also runs your own apps, follow the [shared-machine priority rule](docs/testing.md#shared-machine) for heavy standalone commands.
  - Run only the specific test file you changed, from its package: `bun test --isolate ./<file>`; for app tests, `nsh test <file>` in `packages/app`. `bun run t -- <file>` from the root runs Bun test files as CI does. See [docs/testing.md](docs/testing.md#runners).
  - Never run `bun run test` for an entire workspace unless explicitly asked.
  - If you must run a broad suite, pipe output to a file and read it afterward: `bun test --isolate ./<file> > /tmp/test-output.txt 2>&1` then read the file.
  - Never re-run a test suite that another agent already ran and reported green — trust the result.
  - The [CI gate](docs/testing.md#ci) runs the unit suites, the daemon e2e manifest and the NSH app's headless sweep; `--full` runs every job. Run the test files your change touches.
- **GitHub Actions run on GitHub-hosted runners only.** Never add a self-hosted runner: a public repository's pull requests would run code on it. Never add `pull_request_target` or any secret besides the read-only deploy key
  (`CC_PROXY_DEPLOY_KEY`) that lets the oc-plugin and app jobs
  clone the private cc-proxy dependency over SSH; never print it, and the jobs must skip cleanly
  when it is absent (forks, outside PRs). Pin every action by its full commit SHA. The `scrub-guard` job gates the rest: it flags personal infrastructure (addresses, device IDs, hostnames) and secrets before they reach the repo. The full gate still runs locally with `bun scripts/ci-local.ts`; see [CI](docs/testing.md#ci).
- Add tests to existing suites and reuse their package scripts and CI jobs instead of creating feature-specific ones.
- **Always run typecheck and lint after every change.**
- **Know which side of `dist` an error is on.** The `client` package typechecks against the protocol's generated `dist` declarations: run `bun run build:shared` before diagnosing cross-package type errors. Bun runtimes read protocol and client source through the `bun` export condition. The NSH app bundles the shared client and protocol; `bun run prepare:protocol` in `packages/app` updates its ignored protocol validators. See [docs/development.md](docs/development.md#workspace-package-builds).
- **Format with `bun fmt`.** `bun run format` formats the repo using the oxfmt settings in `.oxfmtrc.json`; the pre-commit hook in `.githooks/` runs `bun fmt --staged` once you `git config core.hooksPath .githooks`. Do not fix formatting by hand. CI and every Mac run the stable Bun pinned in `scripts/bun-version.txt`, and the formatter ships inside Bun, so formatting changes only when the pin moves. A Bun bump is a deliberate commit that changes the pin, runs `bun run format` and runs the gate ([bumping Bun](docs/development.md#bumping-bun)).
- **Always use package scripts for linting and formatting.** For targeted checks, pass file paths through the package script:
  - `bun run lint -- packages/cli/src/index.ts`
  - `bun run format:files -- CLAUDE.md packages/cli/src/index.ts`
- **Every release ships Hoorse Beta too.** At release, build and install the beta from the same commit as the release, so the beta is 100% equal to that version. After the release, new work goes to the beta first: merge the work branches into `beta/<next version>` and rebuild the beta as they land, so the maintainer tests there. The next release then ships what the beta proved. The beta is its own signed app (`com.ragokan.hoorse.beta` on every platform), with its own storage and keychain names, so it runs beside Hoorse on the same Mac, iPad or phone. [UPDATE.md](UPDATE.md#hoorse-beta) owns packaging and installs.
- **Less custom code, and a fixed dependency direction.** Reduce lines and custom logic. In the app, prefer what NSH has built in (components, modules, packages); in the daemon, CLI and scripts, prefer what Bun has built in; else use a good, maintained package; write our own code last. Delete custom logic that one of those already covers; breaking changes in code, internals and APIs are acceptable. **But never change how people use the app:** any change to behavior or appearance a user would notice needs the maintainer's approval first. The maintainer decides from before/after images: screenshots of both states (a sequence of frames for a behavior), on the phone and the Mac where both apply. Name each new dependency in its commit. **Hoorse depends on oc-plugin, which depends on cc-proxy.** oc-plugin is a built-in part of Hoorse, so Hoorse reuses its logic instead of keeping a copy, and oc-plugin reuses cc-proxy's the same way. Never the reverse: cc-proxy imports neither, and oc-plugin never imports Hoorse (`packages/oc-plugin/scripts/standalone.test.ts` and its lint config enforce it). **Hoorse is a thin layer over OpenCode:** wherever OpenCode's own logic, API, events or SDK (`@opencode/client`) covers something, use it directly and delete Hoorse's wrapper for it (state mirrors, bookkeeping, re-implemented rules, duplicated types). Keep Hoorse's own layer only where it earns its place: notifications, performance (especially on the phone), and what OpenCode lacks (several hosts, the machine, end-to-end encryption and similar).
- **Ship a matched app, daemon and plugin.** Follow [protocol compatibility](docs/protocol-compatibility.md), [schema purity](docs/protocol-validation.md) and [RPC names](docs/protocol-compatibility.md#rpc-names).

## Platform gating

The NSH app ships on macOS, iOS and Android. The browser hosts development and tests.
Follow [platform gating](docs/coding-standards.md#platform-gating),
[hover](docs/hover.md) and [native panel ownership](docs/mobile-panels.md).

## Debugging

Find the complete daemon logs and traces in the $HOORSE_HOME/daemon.log
