# AGENTS.md

Hoorse monitors and controls OpenCode sessions from your phone, tablet and desktop. Your code stays on your machine. See [product](docs/product.md).

**Runtime:** OpenCode V2 only, extended by hoorse-oc-plugin (oc-plugin), in `packages/oc-plugin`. The installed CLI is `hoorse`, workspace packages use `@hoorse/*`, and environment variables use `HOORSE_*`. [UPDATE.md](UPDATE.md#installed-identities) owns permanent installation identities.

**Picking the work up?** Read [STATUS.md](STATUS.md) for where things stand and what comes next, then [MEMORY.md](MEMORY.md) for working agreements and the gotchas earlier sessions hit. [UPDATE.md](UPDATE.md) owns building, signing and installing a release. Update all three when you finish a task, and add user-facing changes to [CHANGELOG.md](CHANGELOG.md).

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

| Doc                                                                  | What's in it                                                                                                  |
| -------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| [docs/product.md](docs/product.md)                                   | What Hoorse is, who it's for, where it's going                                                                |
| [docs/architecture.md](docs/architecture.md)                         | OpenCode/plugin/daemon ownership, package boundaries and transport constraints                                |
| [docs/agent-lifecycle.md](docs/agent-lifecycle.md)                   | Sessions, subagents, delegation, archive and automatic archive                                                |
| [docs/history.md](docs/history.md)                                   | History filters, selection, Cmd+A ownership, and bulk delete, archive and restore                             |
| [docs/data-model.md](docs/data-model.md)                             | OpenCode DB, plugin storage, annotations and retained daemon files                                            |
| [docs/glossary.md](docs/glossary.md)                                 | Session, subagent, Agent, folder and host terminology                                                         |
| [docs/coding-standards.md](docs/coding-standards.md)                 | Type hygiene, error handling, state design, NSH patterns, file organization                                   |
| [docs/design.md](docs/design.md)                                     | Design system — tokens, buttons, hierarchy, density, alignment rails, states, what's forbidden                |
| [docs/forms.md](docs/forms.md)                                       | Form models, editing lifetime, shared controls and Automation/Agent examples                                  |
| [docs/hover.md](docs/hover.md)                                       | Plain-view hover boundaries, stable session-row actions, native fallback and floating gaps                    |
| [docs/floating-panels.md](docs/floating-panels.md)                   | Anchored popovers — placement, sheet lifetime, keyboard insets and safe areas                                 |
| [docs/composer-triggers.md](docs/composer-triggers.md)               | `@` files, `$` skills and `/` commands with `/compact`: word-start and code rules, send-time skill attachment |
| [docs/keyboard-shortcuts.md](docs/keyboard-shortcuts.md)             | Current folder bindings, key sources and overlay/focus ownership                                              |
| [docs/menus.md](docs/menus.md)                                       | The menu engine — popover vs sheet, submenu pages, hover intent, when a decision earns a submenu              |
| [docs/machine.md](docs/machine.md)                                   | Machine tab: machines across hosts, SSH-read Macs, `machines` config, sessions and cost                       |
| [docs/notifications.md](docs/notifications.md)                       | Native session push, Android taps, desktop delivery, presence and integration limits                          |
| [docs/file-icons.md](docs/file-icons.md)                             | Material icon theme integration for the file explorer                                                         |
| [docs/opencode.md](docs/opencode.md)                                 | Installed OpenCode, version rule, service modes, config, plugin and Agents                                    |
| [docs/development.md](docs/development.md)                           | OpenCode/dev daemon setup, dev home, shared builds, CLI and profiling                                         |
| [docs/diagnostics-log.md](docs/diagnostics-log.md)                   | The daemon's retained problems, app console logging, redaction and bounds                                     |
| [docs/protocol-compatibility.md](docs/protocol-compatibility.md)     | Additive Hoorse wire, RPC names, native payloads and gap recovery                                             |
| [docs/protocol-validation.md](docs/protocol-validation.md)           | ArkType precompiled validation, the config module, per-runtime precompiling, schema-purity rules              |
| [docs/connected-hosts.md](docs/connected-hosts.md)                   | Direct app connections: routes and encrypted backups, identity, saved hosts, reconnect and app wake           |
| [docs/permissions.md](docs/permissions.md)                           | Hoorse surface permissions, admission and OpenCode tool authority                                             |
| [docs/accounts.md](docs/accounts.md)                                 | cc-proxy Claude ownership, adoption and pool reads                                                            |
| [docs/mcp-servers.md](docs/mcp-servers.md)                           | Native MCP definitions and plugin folder toggles, control-folder policy and reconnect                         |
| [docs/agent-stream-performance.md](docs/agent-stream-performance.md) | Native stream rendering — paced reveal, stable rows, Markdown cost and current checks                         |
| [docs/running-indicators.md](docs/running-indicators.md)             | Loader, status ring and tool-call shimmer: motion policy and frame cost                                       |
| [docs/agent-stream-disclosure.md](docs/agent-stream-disclosure.md)   | Timeline disclosure holds, compaction markers and native scroll ownership                                     |
| [docs/timeline-sync.md](docs/timeline-sync.md)                       | Native message sources, bounded snapshot recovery, message identity and paging                                |
| [docs/markdown-renderer.md](docs/markdown-renderer.md)               | Shared Markdown engine, native selection, links, images and library constraints                               |
| [docs/file-observation.md](docs/file-observation.md)                 | Native VCS reads and retained per-file conflict observation                                                   |
| [docs/testing.md](docs/testing.md)                                   | Runners, isolated OpenCode/fake model, browser fixture, GitHub CI and the local gate                          |
| [docs/caching.md](docs/caching.md)                                   | Shared tool caches in `~/.cache/hoorse`, heavy slots and `bun run t`                                          |
| [docs/qa.md](docs/qa.md)                                             | QA evidence bar for pull requests — platform matrix, version drift, performance, UI proof                     |
| [docs/mobile-panels.md](docs/mobile-panels.md)                       | Compact sidebar gestures and Back ownership, revisions, native retained-panel constraints                     |
| [docs/side-panel.md](docs/side-panel.md)                             | Scoped folder/session panels, typed slots, column/sheet presentation, edits and persistence                   |
| [docs/work-card.md](docs/work-card.md)                               | The Work card: needs, links, watches and repositories, its record and state, placements, jumps and push       |
| [docs/board.md](docs/board.md)                                       | The Board: GitHub reads in the plugin, the nav row, Project, item page, Start session, sources and phone      |
| [docs/ad-hoc-daemon-testing.md](docs/ad-hoc-daemon-testing.md)       | Kept-service fixtures, native runtime tests, timing and cleanup                                               |
| [docs/android.md](docs/android.md)                                   | Packaging, hardware Back, permissions and worktree daemon routing                                             |
| [packages/app/AGENTS.md](packages/app/AGENTS.md)                     | The NSH app: commands, hard rules, native modules and packaging                                               |
| [docs/nsh-upstream-issues.md](docs/nsh-upstream-issues.md)           | Issues filed on NSH, their state and the workarounds Hoorse keeps until they land                             |
| [docs/security.md](docs/security.md)                                 | Admission, route allowlist, private native files and tickets                                                  |
| [docs/trustme.md](docs/trustme.md)                                   | Trustme, the household build: build-time removal from Hoorse, its OpenCode instance                           |

### Writing docs

- **Integrate, don't append.** Find the doc that owns the subject and rewrite the part that is now wrong. The standard failure is finishing a task and adding a paragraph to the bottom of the closest-looking doc; ten tasks later the doc is a pile of paragraphs in discovery order.
- **Don't document logic.** Prose that restates code drifts from the code and loses. Write down what the code can't tell you: why something is shaped the way it is, the gotcha that cost an afternoon, conventions nothing enforces, constraints that span packages or versions. If a reader could get it in two minutes by opening the file, cut it.
- **One fact, one doc.** Every other mention is a link. If you are about to write the same paragraph in two docs, one of them is a link.
- **Respect the layers.** This file names things and links out. Activity docs like `docs/qa.md` and `docs/testing.md` set the bar for a kind of work. Subject docs like `docs/design.md` own one thing completely. A layer never re-explains the one below it.
- **One subject per doc.** If the subject doesn't fit in a sentence, split the doc. A section per provider, vendor, or platform is a table plus one worked example.
- **Delete.** Obsolete sections go. Prefer a `packages/app/src/thing.ts:120` reference over a pasted block.
- **New doc?** Add a row to the table above and link it from the docs that should send readers there.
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

**Builds, checks and tests run through the build-runner script, `rb.sh`, which lives outside the repo** (`RB_SH` points to it; set it in `~/.config/hoorse/devices.env`, see [host and device settings](docs/development.md#host-and-device-settings)). It mirrors the worktree to a free build host and runs the command there: `rb.sh [--host <h>] [--pull <path>]... [--] <command…>`. `RB_NSH` selects the NSH CLI; use the nightly that matches `packages/app/nsh.lock`. Never wrap it in a login shell: the profile can put another NSH first. Without it, run the commands on this page directly on a machine you can spare.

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
  (`CC_PROXY_DEPLOY_KEY`, created by `scripts/ci-keys.sh`) that lets the oc-plugin and app jobs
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
