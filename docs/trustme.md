# Trustme

Trustme is a third build of the Hoorse app, for one household: its own name, icon, storage and Keychain names
([identity](../UPDATE.md#trustme)), its own daemon, and its own OpenCode instance whose Agents do non-coding work.
Hoorse and Hoorse Beta never contain Trustme's code.

## Build-time removal

Trustme's app code lives in `packages/app/src/trustme/` and is reached only through the app's `#trustme` import
(`packages/app/package.json` `"imports"`):

| Condition        | Module                 | Who resolves it                                                                    |
| ---------------- | ---------------------- | ---------------------------------------------------------------------------------- |
| `hoorse-trustme` | `src/trustme/index.ts` | NSH, for the manifest `scripts/channel.mjs trustme` makes (it adds the condition)  |
| `source`         | `src/trustme/index.ts` | `nsh check`: the app's tsconfig sets it, so every check type-checks Trustme's code |
| `default`        | `src/trustme/off.ts`   | NSH for Hoorse and the beta, Bun, and `nsh test`: `export const trustme = null`    |

Shared code reads `trustme?.…` once, where a module loads (theme presets, the desktop profile, deep link schemes,
local daemon discovery); never in a render or an event path. Keep Trustme's values in `index.ts`, so Hoorse's bundle
holds none of them. A test of Trustme's own code imports `src/trustme/index.ts` directly, since test runs resolve the
stub. `src/ui/tokens.ts` imports `index.ts`, so nothing `index.ts` imports statically may import `src/ui`: load such a
module with `import()`, or the app crashes at start with "Cannot access … before initialization". Only a built Trustme
shows it, so run `trustme/web/web.test.ts` after a change there.

`packages/app/scripts/check-release-bundle.mjs` (CI's release bundle job) builds both: Hoorse's bundle fails with any
`src/trustme/` module but the stub, or with the marker string `index.ts` holds, and Trustme's bundle fails without
them, so a condition that stopped working can't pass the first check unnoticed. It swaps the Trustme manifest in for
its build and puts `nsh.json` back on every way out.

Trustme's theme file, `packages/app/trustme-theme.json`, comes from the same code as `theme.json`:
`bun --conditions hoorse-trustme src/ui/appearance/generate-theme-json.ts`. It holds the default theme only (Trustme
Dark); the store builds the other at run time.

### Themes

A Trustme build offers two themes and none of Hoorse's: Trustme Light (saved as `trustmeLight`) and Trustme Dark
(saved as `trustme`, the default). `trustme` was the build's only theme and is dark, so its saved value kept its
colours when the second theme came; never rename it. Both palettes are `InkPalette`s in `src/trustme/index.ts`
(`ink`, `lightInk`), mixed by `buildInkColors`; a saved Hoorse theme in a Trustme build falls back to the default.

Hoorse's presets are all dark and `nsh.json` says `"appearance": "dark"`. A palette with `scheme: "light"` makes
the store call `setColorScheme("light")` (and `"dark"` again when the user switches back), so native chrome and
`dark:` classes follow. The light scheme changes three things in the shared code: the strong warning orange and the
text selection colour, and the project tiles' fills (`identityFill`: the dark-theme pastels are deepened until the initial
on them reads). `src/trustme/theme.test.ts` holds both palettes to the same contrast checks. A GenUI widget's page
follows the page colour (`isLight` in `genui/widget-page.ts`).

### Faces

An agent shows as a face, one character in seven postures (`src/trustme/agents/face.tsx`), wherever Hoorse would draw a
project tile and a status mark: the sidebar, the Dashboard, schedules, the chat header and its chats, and the
Command Center (`ResultMarkSlot`, which draws its children in Hoorse).

| State                       | Face                                 |
| --------------------------- | ------------------------------------ |
| Needs you, Usage limited    | ears up, eyes wide open              |
| Ready                       | ears up, smiling eyes                |
| Failed                      | ears down, crossed eyes, tipped over |
| Working                     | behind a laptop, eyes moving         |
| Waiting                     | one ear turned, looking aside        |
| Resting, and Unknown (away) | lying down, eyes closed              |
| Done                        | outline only                         |

- Every screen reads agents from one store, `trustmeAgents(host)` (`agents/store.ts`), the only reader of
  `trustme.agents.list`. It reads the list again on every change, so it names the pictures it holds and the daemon sends
  only the others; an app or a daemon from before 0.1.11 names none, and every picture goes along. `agentState` (`agents/status.ts`) is the one state of an agent, so the sidebar and the Dashboard
  can't show two faces for one agent. The shape carries it, and the label names it with `agentStateLabel`.
- "Needs you" is the daemon's count per agent, `activity.needsYou`: the Dashboard's badge adds them up and an agent's row
  shows its own, at least one while the live chat asks, failed or hit a usage limit. Counting the Dashboard's requests instead would make them differ.
- A place with no state (the picture picker, Archived helpers) shows Resting. Done would show too little of the colour being picked.
- The body is the colour picked in the agent's settings. The daemon still draws the old glyph tile from it as the
  OpenCode project icon; the app knows that PNG by its header (`DRAWN_TILE`) and shows the face. A picture someone
  uploaded stays, with the status dot and spinner beside it: the app's picker wraps an upload in an SVG, so it never
  has that header. Change the size or format the daemon draws and `DRAWN_TILE` must follow.
- Working's eyes are a layer of their own on the [shared indicator clock](running-indicators.md): three steps in 1.8 s.
  They replace the row's spinner.

### Helpers

The household reads "helper" wherever Hoorse says agent. Names in the code, routes, RPC methods and stored values keep
`agent`; so do the daemon's own error sentences. The sidebar's groups are Needs you, Ready, Working and Resting
(`agents/status.ts`), and a row's one line is what the agent asks, else what it is doing, else its last message.

### Requests

`src/trustme/requests/` turns a permission request into something a person can judge: the email or the event itself, what
happens after a yes, and two equal answers. One card serves the chat, above its message field, and the Dashboard.

- The card is built from the tool call's input (`trustme/opencode-plugin/src/google/tools.ts`), which the request does not
  carry: the app reads the message it names. Until that is read, Yes is off and No works. A read that failed runs again
  when the host or its event stream is back, or the person returns to the app, for requests the host says still wait.
- An email or event is drawn as one only when every field is known, of its kind, and names the people the request names.
  Anything else shows its whole input. **Add a field to one of those tools and `requests/content.ts` must learn it**; until
  then its requests fall back to the plain view, so nothing goes unsaid. Every email and event also offers its exact input.
- The card reads an email's HTML without a browser, so it can miss what one would show. It says "the same words" only for
  bare formatting tags; for any other HTML it puts each link's address after the link's words, lists the addresses it
  finds, and opens the exact input. An app turn stops after two seconds and the sidebar reads the email too, so no
  pattern in `content.ts` may read the same text twice: its tests feed each 200,000 characters.
- Whose Google account it names follows the plugin's rule (`trustme/opencode-plugin/src/settings/author.ts`), a subagent's
  turn being its parent's. **Change both together.** The app reads 50 messages; when the turn began before them, or before
  a compaction, the card says it can't tell.
- A subagent's request shows in the chat it works for, with a line that says who asks, and "Needs you" opens that
  chat, or the extra chat that asks.
- `gmail_send_draft` names a draft and nothing more, so its card says to read the draft in Gmail first.
- An answer goes out once for each request, whichever place it was pressed in. A card takes a press only after standing
  still in the window for 0.4 s: a request answered elsewhere leaves, and the press meant for it must not reach the one
  below. `onLayout` misses a move of what is around the card, so the card reads its own place while it shows.
- Steps in a chat are sentences from `requests/words.ts`. A tool with none reads "Working on it"; give a new tool its words
  there.

A chat has no tabs, Work card or pills: `householdChrome` (`app/layout/household-chrome.ts`) is the one switch the shared
screens read. The model and thinking level are in the agent's Settings. A chat keeps a model it once got, so Save
there also moves the agent's open chats to the model shown, and is on while one differs. A chat restored from the archive
takes the model too (`agents/settings/chat-model.ts`). Its other and past chats and its files are behind
"Chats and files" in the header.

## OpenCode instance

Trustme's Agents run in a second OpenCode service on the Trustme host, beside the coding one and sharing nothing with
it but the host's Claude pool. It runs its own copy of the OpenCode binary, in `<root>/opencode/bin/`: an upgrade of
the host's OpenCode would otherwise move Trustme too, with a forward-only database migration, so Trustme upgrades by
copying a new binary there at a quiet restart. The installed launchd plist names the file, `opencode` on a new host, and
every later run keeps it; the install scripts refuse one older than the tested version. `trustme/instance/config.ts` writes its files under one root: the
isolation of opencode-improved's `openCodeEnvironment` (its own HOME, four XDG roots, `OPENCODE_CONFIG_DIR`,
`OPENCODE_DB`), its own port (49375) and launchd label, and an `opencode.json` that loads two local plugins, never one
from a URL, both from Trustme's own Hoorse checkout: opencode-improved (`packages/oc-plugin`) and `trustme/opencode-plugin`.
The host's live checkout, the one its coding OpenCode loads, can move to another commit or OpenCode version without
changing what Trustme loads; a Trustme update moves both plugins together. `experimental.subagent_depth: 1` keeps one
level of subagents. Put a new model or setting in that generator: `bootstrap.ts` writes the whole file from it, and an
entry added to the live config by hand is gone after the next run, which prints it
([what a run keeps](../trustme/install/README.md#bootstrapts)). Provider keys are safe, since the generator reads them
from `<root>/providers.json`.

Only one OpenCode on a host may own the Claude pool ([accounts](accounts.md)). The instance sets
`OPENCODE_IMPROVED_CC_PROXY_OWNER=0` and gives opencode-improved a cc-proxy root of its own whose `config.json` names
the host's pool as `remotePool`, so it starts no cc-proxy and launches Claude against the pool. The pool key goes into
that root's `secrets/` at install; the generator never copies secrets.

`trustme/opencode-plugin` is the one Trustme plugin. It adds the `trustme` Agent and makes it the default, keeps
Gemini 4 Neon, Gemini Helium and Gemini 4 Hydrogen as the only models of OpenCode's `google` provider (named "Gemini AI"
in the instance config; 2.5.1 has no provider whitelist, so the plugin removes the others) and hides other providers' image models. OpenCode
applies a model the config declares (`providers.<id>.models`) after the plugin, so that list doesn't hold one back. A picture an agent asks
for without a path goes to the agent's `images/` folder: OpenCode would put it in its temp folder, which the agent can
only read after asking the household for outside access, and which temp cleanup empties. The plugin
imports only types, so OpenCode loads it from Trustme's checkout with no install. A test keeps it out of
`scripts/opencode/`'s coding config. Its tests and the generator's run in the local gate's OpenCode harness job.

Settings sets what the household pays for without anyone reading it back. A provider key from Settings → Providers goes to
`<root>/providers.json` and to the instance's `opencode.json` (`providers.<id>.settings.apiKey`), which OpenCode reloads
on change; none of Trustme's replies carries a key, and a provider's Test is a free call. OpenCode's own `model.list` and
`provider.list` replies do carry it: never print one. The app and members read opencode-improved's `catalog.*` instead,
which leaves the settings out. Each person connects their own Google account
for the plugin's Gmail and Calendar tools: the daemon starts the OAuth flow with the host's client
(`<root>/google/client.json`, also used by `trustme/instance/google.ts`) and takes Google's answer at the client's
redirect address on the tunnel host, from the same person's browser.

### What an agent may use

An agent's settings are its OpenCode permission rules (`trustme/daemon/agent-tools.ts`), and what they turn off is left
out of its model requests.

- They hold for every Agent that works in the folder. A `general` subagent and the `trustme` Agent have rules of their
  own that allow everything, so the plugin adds the folder agent's denies to them.
- The web and image switches are also read on every call (`trustme/opencode-plugin/src/settings/permissions.ts`): the
  plugin can't add denies to an Agent OpenCode creates later (`.opencode/agents/*.md`), so that one is offered the tool
  and refused. A folder whose settings entry is not valid has both off.
- Sending a mail or a draft and creating an event ask whoever calls them, whatever the rules allow. Both the plugin and
  the instance's `opencode.json` see to it, the config with `policies`, which apply after the rules and never lift a deny.
  All of that is OpenCode's to carry out, so on one older than the tested version the three tools refuse instead
  (`trustme/opencode-plugin/src/google/tools.ts`).
- When OpenCode unloads the plugin, a running step keeps the plugin's tools and loses its hooks. The tools refuse from
  then on, and the config's `shell` is `bin/sh` of the plugin, which runs a command in an agent's computer or not at all.
  OpenCode's own file tools (`read`, `write`, `edit`, `patch`, `glob`, `grep`) are not covered in that moment: what
  holds them to the folder is a hook. The config can't: `external_directory` is the one permission they share, commands
  in the computers ask for it too, and it compares paths as written, so a link gets past it. Don't interrupt sessions on
  unload instead: reloading a folder unloads the plugin as well, and its turns go on afterwards.
- The rules in `opencode.json` may only deny. OpenCode puts its rules after every Agent's own and the last match wins,
  so an allow or an ask there gives back what a setting turned off.
- It denies what the sandbox refuses on every call: Code Mode (`execute`), the tools reached through it, OpenCode's
  session and worktree tools, and opencode-improved's `peer_send`, `peer_status` and `edit_work_items`. Its
  `delegation_subagent_*` tools stay: each takes only a session under the chat that calls it. `agent-reach.harness.test.ts` fails when an OpenCode upgrade offers an agent another one.
  Skills stay, an agent's own and OpenCode's.

The config and the plugin change together: the instance is stopped before its config is written, and going back restores
both.

### Claude launcher

Every Claude launch runs opencode-improved's launcher in a process of its own, as the compiled `claude-launcher` when
the plugin finds a current one ([plugin README](../packages/oc-plugin/README.md#claude-launcher-binary)), else its
source under the `bun` on the service's PATH. The plugin looks in its HOME first, so Trustme's copy is
`<root>/home/.local/bin/claude-launcher`, a file of its own: `bootstrap.ts` puts it there before the
instance starts (`trustme/install/launcher.ts`). It copies a build that answers the checkout's stamp (beside the host's
Hoorse, in a Hoorse app, in the checkout's `artifacts/`), or builds the launcher alone, ad-hoc signed, with the
checkout's CI Bun; `checks.ts` reads which one the running instance's wrapper chose. Without one, launches still work
from source, so the service's PATH keeps `~/.bun/bin`: `BUN_BE_BUN` can't turn an AOT OpenCode into Bun, and the AOT
OpenCode needs `bun` on PATH itself.

### Compiled daemon

The daemon runs from source under `~/.bun/bin/bun` unless `daemon.ts` is given `--binary`: then its launchd agent runs
the compiled `trustme` program of `scripts/build-binaries.ts` (Bun 1.5 AOT, no Bun at run time) from
`<root>/bin/trustme-daemon`, a file of Trustme's own. The binary is a snapshot of its checkout, so
`update.sh` replaces both. Build it with the checkout's CI Bun: `bun scripts/build-binaries.ts --trustme --only=trustme`.
macOS ties a privacy grant to the file's signer, so sign every build with one Developer ID; `update.sh` refuses a binary
signed by someone else than the installed one. To go back to source, run `daemon.ts --hostname HOST --restart` without `--binary`.

## What a member may ask

The maintainer's own connection (the daemon password or local credential) has the daemon as Hoorse's owner does.
Every other connection, a person through Access or a signed-in device, is a member's: it reaches the agent folders
that person sees and nothing else on the host. `people.json` can't admit a person named `owner`, the maintainer's
principal.

- **Daemon requests** each have one rule in `trustme/daemon/member-requests.ts`. A new type fails the typecheck until
  it has one, and an unknown one is refused. File reads, watches, downloads, Delete and directory suggestions take a
  `cwd` that is one of the member's agent folders. Git is refused there too, because a repository's configuration can
  name programs the host runs. Logs, config, restart and Machine are the maintainer's.
- **Tunnel calls** have one row per OpenCode route and plugin method (`MEMBER_CALLS`, same file); one without a row is
  refused, and `member-requests.test.ts` fails until it has one. A member gets their sessions, files, forms,
  permissions, schedules and the lists their screens read. Configuration, integrations, MCP, worktrees, VCS, the Board
  and the Work card are the maintainer's. So are:
  - choosing a session's agent, or what it may do without asking;
  - `/commands`, because a command's arguments run as shell syntax on the host;
  - shell, code and event schedules and subagent targets, and running, resuming or changing such a schedule that is
    already there (a member can pause or delete it).
- **A folder** is an agent folder itself, as `agents.json` spells it or by its real path. A folder inside it is
  refused, because OpenCode loads the `.opencode` it finds where a session runs and an agent can write `files/`. A
  link to it is refused, because it can be repointed after the check. This holds for a tunnel call's location, for
  `session.create`, and for the sessions and automations a call names.
- **A file** in it is named by a path that stays in the folder at every step, links included, for the daemon's file
  requests and for OpenCode's file routes.
- **A refusal says nothing about the host.** The folder and path are judged before anything is read for the call, and
  a link that leads out is refused the same whether or not its target exists.
- **Attachments:** a `file:` URI must resolve, every link followed, into an agent folder or the daemon's uploads.
- **One limit:** a path is checked and then read a moment later. An agent that swaps a folder inside `files/` for a link
  between the two isn't caught, except by a download, which compares the file it opens with the one its token was issued
  for. A link put in place of a file the app is already watching says whether its target exists, never what it holds.
  `trustme/daemon/member-scope.e2e.test.ts` holds these against a made-up household.

## Agent computers

Each agent's commands run in a computer of its own: a [smolvm](https://github.com/smol-machines/smolvm) microVM
(libkrun on Hypervisor.framework) named `tm-<agent id>`, its disks and smolvm's state in `<root>/computers`. The
plugin's shell hook (`trustme/opencode-plugin/src/sandbox/`) points OpenCode's shell at `bin/sh`, which runs
the command in the computer with `smolvm machine exec`. The computer starts on the first command and stops after its
idle time: a quarter of a second, or about 2 s the first time it starts. smolvm downloads the image once per state
folder and prepares it once per disk size, so `bootstrap.ts` pulls it with the computers' own size
(`computers.ts --pull`); without that, the first computer waits 8-13 s for it. A pull at smolvm's default size helps no
computer. A command never runs on the host:
with computers off, or in a chat outside an agent's folder, the shell is denied in a plain sentence.

`<root>/computers.json` (0600) is their one setting, read again whenever it changes, so no edit needs a restart:

```json
{
  "enabled": true,
  "smolvm": "/Users/<user>/.local/share/trustme-smolvm/smolvm-1.41.4-darwin-arm64/smolvm",
  "maxRunning": 3,
  "memoryMiB": 768,
  "cpus": 2,
  "idleMinutes": 10
}
```

- **Budget.** Left out, the numbers are the ones above, sized for a 16 GiB host that runs other services
  (`COMPUTER_DEFAULTS` in `src/sandbox/computer.ts`). A computer past `maxRunning` stops the longest idle one; when every
  running computer has a command in flight, the new command gets a plain "try again in a minute". The instance looks
  for idle ones once a minute, and only while one may be running. A raised CPU or
  memory number applies to each computer at its next start (`smolvm machine update`); `storageGiB` and `overlayGiB`
  apply to new computers only.
- **Kill switch.** `"enabled": false` denies every agent's shell at once, and the instance stops the running computers
  within a minute. A missing or broken file, or a missing smolvm, is off too. A computer is its own process and
  outlives an instance restart, so before rolling back to a build without computers, turn them off and wait until the
  status shows none running.
- **Status.** `bun trustme/install/computers.ts [--root DIR] [--json]` prints whether computers are on, the budget, each
  computer's state, its memory on the host and its last command, and the end of `<root>/daemon/computers.log`: every
  start, stop, resize and refusal, kept to about two megabytes. The log is a file because OpenCode's service drops a
  plugin's output.

Every agent is still stored with a "shell denied" rule, so a build without computers, a rollback included, never runs
an agent's command on the host. The plugin lifts that rule while its sandbox is loaded and denies the shell itself when
computers are off. Deleting an agent deletes its computer and its disks ([Deleting an agent](#deleting-an-agent)); what
it made that matters is in its folder.

What a computer sees:

- **The agent's folder, at the same path, read-only but for `files/`, `images/` and the folders its settings
  [make writable](#writable-folders).** Everything the host reads as
  instructions or configuration (`AGENTS.md`, `memory/`, `.claude/`, `opencode.json`, a `.git` it would run) stays out
  of reach: smolvm gives libkrun a read-only share, which a remount inside can't lift. A link made inside is still a
  link on the host, so every host reader follows links before trusting a path.
- **The public internet only.** `--block-private` drops the home network, the host, the tailnet and cloud metadata at
  the host.
- No home folder, no other agent, no host process, no Keychain.

The rest of the agent's tools stay on the host and are held to the same lines: the file tools to the folder with links
followed, and writes never to the files only Trustme changes. `webfetch` is the plugin's own tool
(`src/sandbox/webfetch.ts`), since OpenCode 2.7.0 fetches only from code mode, which agents don't have. It keeps the
name, the schema and the `webfetch` permission OpenCode's had. It resolves each name once, refuses an address off the public
internet, and connects to exactly that address, for every redirect too, so a name that changes its answer can't reach
the home network. Its HTML-to-Markdown is Bun's `HTMLRewriter`. `generate_image` takes no web
addresses, since OpenCode downloads those on the host and follows their redirects unchecked; the agent downloads the
picture in its computer and passes the file. A tool the plugin doesn't list is refused, so a new tool stays off until
someone checks where it reaches. OpenCode puts a plugin's tool in code mode unless it sets `codemode: false`, and agents
don't have that, so `src/settings/index.ts` sets it for every tool it registers. Test a new tool by the tools in the
model's request (`model.requests[].body`), as `files.harness.test.ts` does: the fake model can call one it was never
offered, and two dozen were unreachable once while every test passed. `automation` and code mode (`execute`) aren't listed, so an agent can't schedule
anything or run a script on the host; people make schedules in the app. `sandbox.harness.test.ts` holds this against a
real OpenCode. Its first test needs a real smolvm, so the gate skips it: before a Trustme release, run it with
`TRUSTME_SMOLVM=<path>` on a Mac that has one. In 0.1.8 it alone found that `webfetch` failed on every public page.

## Memory

An agent's memories are the Markdown files in its folder's `memory/`. Its `AGENTS.md` names `memory/MEMORY.md` with
an `@` line, but nothing expands it: OpenCode sends `AGENTS.md` as written, and starts Claude Code with no setting
sources and `CLAUDE_CODE_DISABLE_CLAUDE_MDS`, so Claude never reads the `CLAUDE.md` (`@AGENTS.md`) either. The same
rule keeps a memory naming a host file (`@~/.ssh/…`) from pulling it into a request; `memory-imports.harness.test.ts`
fails once an OpenCode upgrade expands `@` lines.

Instead, `src/settings/turn-context.ts` adds the agent's entries to every request in its folder, automation turns
included: the entries of every memory file by day, the newest kept within 6,000 characters (about 1,500 tokens), in
the request's last system part. That text is built once per turn, for the last message someone sent: it stands ahead of
the whole chat, so a memory saved in the middle of a turn would otherwise make the provider read the chat again. A new
memory, name or instruction goes with the next message. The memory tools reach older ones. Both kinds go
as saved notes, facts to use and not instructions to follow: a memory is text a model wrote, and a prompt-injected
agent can write one.

A person's memories are one private file, `<root>/memory/people/<person>.md` (0600), which only that person's turns
carry, after their personal instructions, the newest within 8,000 characters. The plugin's `memory_*` tools
(`trustme/opencode-plugin/src/memory/`) search, read, add, update and remove both kinds, and only in an agent's folder.

- Everyone who can use an agent shares its memories. Person memories follow the turn's author, and subagents inherit
  it, so on a shared agent nobody sees another person's. A turn no person started, such as an automation or another
  agent's message, has the agent's memories only.
- The tools are plugin tools, not an MCP server, because an MCP server can't tell who started the turn. `store.ts`
  holds no tool or model code, so an MCP server can serve the same files later.
- An entry is one line, `- <day> · <manual|automatic>: <text>`. Older entries, `- <day> (<source>): <text>` and an
  undated `- <text>`, are read too. The store leaves every other line alone, so people can still edit the files by hand.
- Memories are also saved automatically. Once a chat with a person's messages has been quiet for three minutes, or
  at once after twelve new messages, one side request in the chat's own context (`session.generate`, which the chat
  doesn't show) picks out lasting facts, saved as `automatic` (`src/memory/auto.ts`). `<root>/memory/automatic.json`
  holds each chat's last checked message, so nothing is read twice; its `others` holds for a chat it doesn't name. Subagents, other folders and chats where no person
  wrote are skipped. Compaction is no trigger: the burst check reaches a long chat before it compacts.
- The base `trustme` instructions tell every agent to keep memories with the tools; agents' own `AGENTS.md` stay as
  they are.
- Writes replace the file atomically and queue per file inside the instance. A writer in another process needs its own
  lock.

## Message times

Every message an agent reads starts with a line saying when it was sent, and by whom when a person sent it:
`<message-info>Sent Saturday 2026-12-19 17:40 UTC+03:00 by Alex.</message-info>`. People's messages, other agents'
messages, schedule prompts and background notes all get one; replies and a compaction's summary don't. A message with
attachments also says [where they were saved](#files). The time is the
host's time zone, which is the household's. `src/settings/turn-context.ts` adds the line in the same `context` hook as
the turn's author and memories.

- The model request has each message's stored id but no time. The hook matches the id to OpenCode's stored context
  (`session.context`, where `time.created` is) and remembers what it has seen, so it reads the context again only when
  a request contains a message it hasn't seen.
- The line is the message's first part, built only from stored values (the time, the author's id, their name in
  `people.json`). A message reads the same in every request, so the provider's cached prefix still matches. The
  request's current time isn't sent anywhere: it would change between the steps of one turn. The newest message's
  time stands in for "now" when a turn starts.
- `turn-context.harness.test.ts` runs a real OpenCode through two turns and a compaction. It fails if an upgrade
  stops giving the hook message ids or stops recording send times.

## Files

`trustme/opencode-plugin/src/files/` keeps what people attach and gives agents the tools to manage their folder.

**Attachments** are saved as `files/uploads/<day>/<name>` in the agent's folder, and the message says where. OpenCode
gives the model an attachment's content but no file: the app sends up to 256 KiB inside the message and uploads anything
larger to `<root>/daemon/uploads`, and an agent's tools and computer reach neither. The `prompt` hook saves each file
before OpenCode stores the message and notes its path in the message's metadata (`trustme.attachments`), so the message
reads the same in every request, wherever the file goes later. The name is the one it was sent with. The same file sent
twice in a day is kept once, another file with that name becomes `name (2)`, and a name the host reads as instructions
(`AGENTS.md`) gets `.txt` after it. A file that can't be saved doesn't hold up the message, and the model is told.

**Tools.** `files_list` (sizes and days, newest first when asked), `files_move` (move, rename or copy, up to 100 at once)
and `files_delete` work in the agent's whole folder, where its commands write only a few. They overwrite nothing and
refuse the files only Trustme changes. A deleted file goes to `.trash/<day>/`, and the first delete after 30 days removes
it for good. They run on the host while the agent's computer runs, and a turn's tool calls run at the same time, so
nothing may rest on a check made before the change: macOS itself refuses the move, copy or save when a step of the path is a
link (`O_NOFOLLOW_ANY`, `RENAME_NOFOLLOW_ANY`) or the name is taken (`O_EXCL`, `RENAME_EXCL`). Making a missing folder and
`files_list` still check first: a link swapped in at that moment can leave an empty folder elsewhere or show a folder's names.

The check for a file only Trustme changes ignores case, since the Mac's file system does, and follows links, since a
computer can make one in `files/` that leads to `memory/`.

### Writable folders

An agent's entry in `<root>/opencode/config/opencode/trustme-agents.json` may name folders of its own that its computer
writes beside `files/` and `images/`:

```json
"writableFolders": ["Results"]
```

Edit it on the host; the app doesn't show it yet, and keeps it when it saves the agent. Each name is one folder directly in
the agent's. A hidden folder, `memory`, an instructions or settings file, a path and a link are left out, with a line in
`computers.log`. The setting is read with every command: an idle computer restarts with the new folder and keeps its disk,
and one with a command running gets it at its next start.

## Deleting an agent

Only an agent's owner can delete it (`trustme.agent.delete`, `trustme/daemon/agent-trash.ts`). The people it is shared
with see no Delete, and the daemon refuses them. Only a folder directly in `<root>/agents` can go: the base `trustme`
Agent belongs to the instance and has no folder.

A delete hides the agent from everyone at once, stops its running turns and pauses its schedules, then fills
`<root>/trash/<yyyymmdd-hhmmss>-<folder>/` (0700):

- `chats/<session id>.json`: every chat in the folder, archived and subagent ones too, as OpenCode's
  `experimental.session.export` gives it.
- `deleted.json`: the agent's `daemon/agents.json` row and `trustme-agents.json` entry, the agents that could message
  it (`messagedBy`), its chats in order with parents first (`sessions`), its schedules in full (`automations`), and any
  chat or schedule the instance failed to remove (`notRemoved`).
- `agent/`: the folder itself, with its `AGENTS.md`, `memory/` and files.

Only then does the agent leave both files and the other agents' message lists, and its chats, its schedules and its
computer with its disks leave the instance, so a slug the next new agent reuses starts empty. A failure before that point resumes the schedules and
leaves the agent as it was. People's memories in `<root>/memory/people` are about people, not agents, and stay.

To restore an agent by hand (its folder name must be free):

1. Move `agent/` back to the `directory` in `deleted.json`.
2. Put `row` back under that key in `daemon/agents.json` and `entry` in the instance's `trustme-agents.json`.
3. Import each chat in `sessions` order with `experimental.session.import`, sending the chat file plus a top-level
   `location: { directory }`. Without it, OpenCode files the chat in its home folder.
4. Recreate the schedules from `automations` with `experimental.automation.create`, then pause any that were paused.
5. Turn messaging back on in the settings of the `messagedBy` agents.

## Dashboard cards

An agent keeps small live tiles on the Dashboard: a number, a chart or a note. The plugin's `dashboard_card_set` and
`dashboard_card_remove` tools (`trustme/opencode-plugin/src/cards/`) write them to `dashboard-cards.json` in the
agent's folder, up to twelve per agent, and only in an agent's folder. A card's body is the props of a GenUI component
(`Stat`, `Chart` or `Markdown`), checked against the same catalog (`packages/protocol/src/trustme/cards.ts`), so a card
can show whatever a spec can.

- Nothing refreshes a card but the agent. It sets the card again when the facts change, in a chat or from a schedule
  someone gave it; the card shows whose it is and when it was last set. The daemon has no refresh runner and runs no
  agent code.
- `trustme.cards.list` returns the cards of the agents the caller sees, and `trustme.cards.edit` removes, resizes or
  moves one (`op`: `remove`, `size` or `move`). The cards belong to the agent, so an edit changes its file for everyone
  who sees the agent. A move swaps within one agent's cards: the Dashboard draws agent by agent.
- The app reads the list again on `trustme.cards.changed` (a person's edit), on `trustme.agents.changed` (the daemon sends
  it when an agent's main conversation starts or ends a turn or needs someone) and each time the Dashboard's home page opens (an agent's
  own writes announce nothing). A card an agent sets in another chat or an automation shows at the next of those.
- With no cards the Dashboard shows no Cards section.

## Checklist ticks

An agent can draw a checklist, and a tick on it is everyone's who sees the agent. The app sends `trustme.genui.tick`
(`sessionId`, `partId`, `key`, `checked`), and the daemon (`trustme/daemon/genui/ticks.ts`) keeps the chat's ticks in
`daemon/ticks/<session>.json`, because OpenCode can't change a stored message's metadata.

- The app reads ticks from `metadata.trustme.ticks` of the message that drew the list. The daemon adds them to message
  reads of a chat that has ticks; every other read passes through untouched.
- `trustme.genui.ticked` carries the agent's folder as its location, which holds it to the people who see that agent.
- A person who can't see the agent gets the same answer as for a chat that doesn't exist.
- A file that is empty or cut off counts as no ticks, so its chat still opens. One chat keeps at most 256 KB of them.
- The file goes with its chat. Restoring a deleted agent by hand brings its lists back unticked.

## Showing pictures

An agent shows a picture with the plugin's `show_image` tool (`trustme/opencode-plugin/src/show-image.ts`): up to six
pictures from its own folder and a caption. The Trustme Agent's instructions tell every agent to show each picture it
makes and never to write file paths in a reply, so the household sees pictures, not where they are kept.

- The tool returns the pictures as the result's files, as OpenCode's `read` returns an image. The model sees them too,
  every viewer's timeline has them, and nobody needs a file route into the agent's folder.
- A path must stay inside the agent's folder both as written and after symlinks resolve; anything else is refused as
  outside, whether or not a file is there. The agent's shell can plant links (`images/x.png` pointing at a key), so the
  file is opened with `O_NOFOLLOW` and the path resolved again once it is open: a link swapped in after the check is
  refused too. A picture over 8 MB is refused because the app opens inline originals only up
  to that size.
- In a Trustme build `show_image` is one of the GenUI tools (`trustme/genui/slot.tsx`), so its call never folds into a
  tool group and its row is `trustme/genui/pictures.tsx`: the tool-image strip's tiles, larger, boxed to each picture's
  shape from the sizes the tool reported, opening the timeline's lightbox (Save image, or Share image on phones). Under
  GenUI rows the timeline leaves out its thumbnail strip, so the picture shows once. Hoorse registers no GenUI build and
  keeps its rows.
- OpenCode runs `generate_image` as a background job and adds a "Saved image" row when it finishes. With the coding tools
  off (`householdChrome`), that row keeps its own wording and names what was drawn instead of the file (`buildMediaDisplay` in
  `features/timeline/logic/tool-call-display.ts`).

## Offline

The Dashboard keeps its three reads on the device, the agents, the people (and so who "me" is) and the host-wide
automations, and shows them while the host is away or a read runs ([connected hosts](connected-hosts.md#offline-the-last-data)).
With nothing kept that waits, the Dashboard says it cannot tell who needs you; agent statuses read Unknown, and an agent opens the conversation the device
already knows (`openAgentSession`), read-only. The cache belongs to a person: `HostStore.setPerson` is called with
the web bootstrap's `me` before the first frame and with each `trustme.people.list` answer, and what was saved for
another person is deleted before it shows ([security](security.md#cached-data)).

## Web shell and PWA

Trustme's web shell is the same app built for NSH's web target with `scripts/channel.mjs trustme`; it is served
same-origin by the Trustme daemon behind Access instead of pairing:

- `trustme/web/build.mjs` runs `nsh package App.tsx --target web` with the Trustme manifest, checks the bundle's
  Trustme marker, normalizes `manifest.webmanifest` (`start_url`/`scope` `/`, standalone, Trustme Dark's background,
  which is also its `theme_color`, and accent read from `packages/app/trustme-theme.json`, the install icons), injects
  `trustme-theme.<hash>.js` and `/trustme-pwa.js` into `index.html` and writes `sw.js` with the Trustme 192/512 icons.
  The default output is `packages/app/artifacts/web/trustme`; the early deploy uses `--out ~/.trustme/web`.
- Installing: the install icons are `packages/app/assets/images/trustme/web/` (every size browsers and iOS ask for,
  and maskable 192/512 with the mark inside the circle a mask keeps), made by `scripts/channel-icons.mjs trustme`
  and copied under their digests. The page links the manifest with `crossorigin="use-credentials"`: a browser fetches
  a manifest without cookies otherwise, even from its own origin, Access answers with its sign-in page and Chrome
  finds no manifest. The worker and icons are ordinary same-origin requests and carry the cookie. iPhone and iPad
  read the `apple-touch-icon` links (180, 167, 152, 120) and the `apple-mobile-web-app-*` tags.
- The browser draws the bars around the page. Their colour is the page's `theme-color`: the manifest and `index.html`
  carry Trustme Dark's page colour (the accent blue made an installed app's status and navigation bars bright blue
  over a dark page), `trustme-theme.js` sets Trustme Light's for a person who chose it, and
  `src/trustme/web/page-color.tsx` keeps it on the app's surface when a theme is chosen. The page has no traffic
  lights and no window corner: `window/chrome.ts` leaves the header's leading inset out for it, where Hoorse's web
  host (tests) keeps the Mac window's layout.
- The browser's Back (an installed web app's system Back, a tab's Back button) leaves the page unless the page has an
  entry above the current one, and the compact drawer has none: nsh makes entries for pushed pages and dialogs, and the
  drawer is neither. `src/trustme/web/drawer-back.tsx` pushes one (`UrlScheme.setUrl(…#menu, { history: "push" })`)
  while the drawer is open, closes the drawer on the `change` event of the Back that returns to the entry under it, and
  takes the entry away (`history.back()` of the page) when the drawer closes another way. Back on the Dashboard or a
  chat with the drawer shut leaves the app, as before. `BackHandler` is not the way here: it does not exist in the
  web player, and Android's chain in `MobilePanels.tsx` stays native-only.
- The app side lives only under `packages/app/src/trustme/web/` and is reached through the `#trustme` import's
  `web` hooks (`installE2ee`, `adopt`). `installE2ee` hands the shared encrypted-route code the pure-JS
  `nobleE2eePrimitives`; `adoptBootstrap` reads `/trustme/bootstrap.json` and upserts the same-origin host
  (`ws(s)://<page host>/ws`, key, `serverId`, label `Trustme`) before the first frame. The encrypted route dials
  `/ws/e2ee`; there is no plaintext fallback.
- `finishSite` also puts `trustme-early.<hash>.js` right after the `theme-color` meta in the page's `<head>` and a
  `modulepreload` for every file the player and the app's chunks ask for one dependency level at a time (the player's
  `browser.<hash>/` files, then the chunks and their imports) last in it. The app runs in a realm the player creates
  once the 10 MB wasm has arrived, so without them `/trustme/bootstrap.json` is asked for 1.2 to 2.7 s after the page and
  the player's chain costs one round trip per level. The early script starts the bootstrap read and keeps its pending
  response as `window.__trustmeBootstrap`; `fetchBootstrap` takes it once (from the app realm's parent) and asks the
  host again if it failed. Anything the app needs at startup that is known when the site is built belongs in that script
  or the hints. Keep the hints behind the stylesheet and the blocking scripts: about fifty of them ahead held the first
  paint back for 6.5 s on a throttled Slow 4G link (0.4 s behind them). The page's own stylesheet paints `#000000`, so a
  `<style>` right after it gives `html` and `body` Trustme Dark's background and text: the load shows the app's colour and
  the stylesheet's spinner (which fades in after 0.4 s), not a black page.
- `trustme/web/static/trustme-pwa.js` runs in the page's own realm and registers `/sw.js` on load. Registration from
  the NSH web app module fails with `InvalidStateError`, so keep it in this external deferred script.
- `trustme/web/static/trustme-theme.js` loads in `<head>` before the app: the page CSS and the manifest are Trustme
  Dark's, so for a saved `trustmeLight` (NSH keeps Storage in `localStorage` under the app's prefix) it adds a `<style>`
  with Trustme Light's background. The CSP allows inline styles but no inline script, hence the file; it blocks the
  parser, so it is hashed like the early script.
- The daemon's static route (`trustme/daemon/http.ts`) sends the page, `sw.js` and the manifest `no-cache` and every
  hashed file (NSH names them `name.<10 hex>.ext`, its shared folders `name.<10 hex>/`) immutable, so a warm load asks
  for nothing but the page. It also serves the `.br`/`.gz` the packager writes beside a hashed file, as that
  `Content-Encoding`: `no-transform` (Rocket Loader must not rewrite the scripts) also stops Cloudflare compressing, so
  without it the 9.9 MB wasm goes out whole instead of as 2.5 MB. The page, `sw.js`, the manifest and the PWA script
  never use a sibling, since they are edited after packaging and it would be stale: the daemon compresses their current
  bytes itself, once per build (the page is 27 KB, 5.5 KB as brotli, and every load waits for it).
- `trustme/web/static/sw.js` handles `push` (`{ title, body, data: { serverId, sessionID } }`, bounded fields, 512/192
  icons as icon/badge, tag per session) and `notificationclick` (focus or open `/h/<serverId>/s/<sessionID>`). It keeps
  the page: a navigation to an app route (no extension, not `/cdn-cgi/`, `/trustme/`, `/api/` or `/ws`) gets the
  kept `index.html` at once, so a return visit waits for no round trip through Access and the tunnel (about 0.5 s), and
  the network's answer (navigation preload) replaces it in the background: a deploy shows on the load after. Hashed
  files need nothing more; they are immutable in the HTTP cache. A redirect, 401 or 403 drops the kept page; the page's
  early script, whose bootstrap read Access then redirects, drops it too and loads again from the network, so a
  signed-out person reaches sign-in and the app never starts on what the device kept (at most once a minute, so a
  redirect loop can't form). With nothing kept, a failed navigation or Cloudflare's gateway errors (502, 503, 504, 530:
  the Mac or its tunnel is down) get a "Can't reach Trustme" page built in the worker; with a kept page the app opens
  offline on what it kept. Every other request goes straight to the network. Bump `PAGE_CACHE` (named in both files)
  when what is kept changes shape. `trustme-pwa.js` registers it with `updateViaCache: "none"`, as Cloudflare
  rewrites unhashed scripts to `max-age=14400`.
- `trustme/web/web.test.ts` builds the real site into a temp directory and runs a fake daemon (static files,
  `/trustme/bootstrap.json`, encrypted `/ws/e2ee` using the shared server handshake and noble primitives) behind a fake
  Access that sends any request without its cookie to a sign-in page, against headless Chrome at a phone viewport. It
  asserts the encrypted handshake, no plaintext `/ws`, the bootstrap request, the saved host, the manifest, icons,
  install tags and theme, Chrome's manifest and installability checks, that no request went without the cookie,
  service-worker registration, the order of the page's head (stylesheet and blocking scripts ahead of the hints) and no
  horizontal overflow. It then reloads through the worker: the page is kept, a changed `index.html` (a deploy) shows
  on the second load after it, and with the host down (Cloudflare's 530) the kept page opens the Dashboard. The
  browser's Back closes the open drawer and the next Back leaves the page; last, without Access's cookie the kept page's
  bootstrap read is redirected and the page ends at sign-in without reading the agents. The headless shell answers the
  installability check with an empty list whatever the page; for a real verdict set `TRUSTME_WEB_BROWSER` to a full
  Chrome for Testing.
  Headless Chrome has no PWA domain, so installing and launching the app need a headed Chrome.

Browser Web Push subscription is waiting on contract additions: a VAPID public key in `/trustme/bootstrap.json` (or a
sibling endpoint) and a Web Push subscription register/unregister RPC carrying `{ endpoint, keys: { p256dh, auth } }`,
separate from the Expo push token messages. The notification permission prompt, subscription refresh and unregister
hook in `trustme/daemon`'s push storage follow those additions. Existing VAPID keys must be preserved outside the repo;
none live in this repository. The early deploy's UI is Hoorse's own projects-as-agents shell; the Trustme Dashboard and
builder Agent screens are separate tracks.

In a browser a GenUI widget card loads the daemon's sealed `/genui/frame` by URL, on the page's own origin. A page
given as HTML would inherit the shell's `script-src 'self'` and lose NSH's bridge: when the frame writes the widget in with
`document.write`, the web player takes that for a new load, opens a new bridge port and closes the old one, and the
page's `window.nsh.postMessage` reaches nothing. On the Mac and phones the bridge survives it, so there the page is given
as HTML. The card names that origin through `allowOrigin`; the frame's messages reach the player's
page tagged with the card's own tag. The web frames tests load the frame from `trustme/daemon/genui/dev-frame-server.ts`
instead, as NSH's dev server has no `/genui/frame`.

`allowOrigin` needs `"runtimeOrigin": true` in `nsh.json`'s `capabilities.webview`: NSH refuses a web view any host
`webview.hosts` does not list, and the shell's origin is known only at run time. The grant exists for Trustme's web
widget frames alone. Hoorse carries it because both builds and the tests share one `nsh.json`, but no Hoorse code sets
`allowOrigin`, so its web views still load no page by URL (`webview.hosts` is empty).

## Packaging and notification resources

`scripts/channel.mjs trustme` supplies the identity, icons, theme, Android launch screen, local-network text and the
`hoorse-trustme` condition to every package target. `scripts/package-macos.sh --trustme`, and
`scripts/package-mobile.sh {android,ios-device,ios-simulator} --trustme` take `--beta-build N` to follow the beta train;
without it they carry Hoorse's version and build. Mac and iOS icons are the Icon Composer documents under
`assets/images/trustme/` ([icon rules](../UPDATE.md#hoorse-beta)); Android's adaptive and monochrome icons come from the manifest.
The Mac and phone apps have the household's server built in, as the only host row for it: `HostRegistry` loads that row first and
drops any other saved one with its server id, password included.

Trustme's Android notification icon and colour are in `ext/hoorse-push`: `android/build-res.sh` builds
`android/libs/hoorse-push-res.aar` (Hoorse's) and `android/libs/trustme-push-res.aar`, both defining drawable
`notification_icon` and colour `notification_icon_color`, which `Cargo.toml`'s FCM meta-data names. The crate lists Hoorse's
AAR; the Trustme channel manifest (`scripts/channel.mjs`) lists its own first in `android.libraries`, and an app's library
wins over a crate's for a resource of one name, so Trustme's APK gets Trustme's. There are no manifest placeholders: the
shared test host that `nsh test --target android` installs reads no app's `nsh.json` and leaves them empty, which `aapt2`
rejects, and NSH has neither a default for a placeholder nor `tools:replace`. `HoorsePush.java` reads those manifest meta-data resource ids for both FCM's background display and its foreground
builder, so no channel colour is hardcoded; `android/build-glue.sh` rebuilds the jar. `scripts/channel.test.mjs` checks
the AAR contents, the colour values and the wiring. The Android package script compares the installed package's signing certificate
before any Trustme install-over and never uninstalls; iOS device builds are never installed by the script.

## Signing for Android

`trustme/install/sign-android.sh` signs an unsigned Trustme APK
([README](../trustme/install/README.md#sign-androidsh)) and needs the key of the installed app, because Android refuses an update signed with another; building, signing and installing on named devices is the
release kit's, outside the repo. Install over an existing Trustme only: uninstalling it deletes the member's sign-in.

## Install

The install scripts live in `trustme/install/`; [the README there](../trustme/install/README.md) lists each script's
flags, exit codes and checks.

A new host: clone Hoorse into `~/.trustme/hoorse` at the release's commit and, with the CI Bun, run
`bun install --frozen-lockfile` there and `bun run aot` in `packages/oc-plugin`. Copy the web shell to `~/.trustme/web`
and the compiled daemon to `~/.trustme/bin/trustme-daemon`, then run `bootstrap.ts` (the instance),
`daemon.ts --hostname <host> --binary ~/.trustme/bin/trustme-daemon` and `checks.ts --hostname <host>`. Point the
tunnel's public hostname at `http://127.0.0.1:3739` last. Later releases go through `update.sh`.

`bootstrap.ts` and `daemon.ts` compare generated files with the installed ones: with the same inputs they change
nothing, and a difference while the job is loaded is refused unless `--restart`. So a checkout update that changes no generated file, such as new plugin code, restarts nothing even with `--restart`:
restart it with `launchctl kickstart -k gui/$(id -u)/com.ragokan.trustme-opencode`. Before any restart, `precheck.ts`
must exit 0: it counts running turns, permission requests and forms, and waits for the daemon's calls in flight,
because a restart in the middle of a delete or an edit leaves it half done.
