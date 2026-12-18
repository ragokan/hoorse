# Trustme migration tooling

Track M of the Trustme move: an idempotent migrator from the old Trustme instance's SQLite snapshot and agent folders
to the new instance layout, plus a one-time `apply` step for things that need the running Trustme OpenCode instance.

## Files

- `migrate.ts` — CLI and write logic. Reads a **snapshot copy** of the old database and the old folders (read-only) and
  writes `--root` (default `~/.trustme`). `--dry-run` prints the plan and writes nothing. Rerunning changes nothing:
  files whose bytes and mode are unchanged keep their mtime, and host-modified agent files are never overwritten.
- `plan.ts` — mapping and validation (model, permissions, people ids, sharing, automations, manifest, JSON documents).
- `icons.ts` — vendored Lucide icon nodes (ISC) and a 256×256 RGBA PNG renderer using macOS `sips` + a pure zlib PNG
  encoder, no extra dependencies.
- `history.ts` — the old chats as archived past chats in the running instance; see [Past chats](#past-chats).
- `apply.ts` — instance-dependent steps, run once the new instance is up: project names/icons via opencode-improved's
  `projects.update` RPC, and paused automations from old schedules via OpenCode's automation API. Idempotent.
- `trustme/opencode-plugin/src/agents/` — the Trustme plugin reader that turns
  `<instance config dir>/trustme-agents.json` into primary OpenCode Agents (INTERFACES.md §9).

## Inputs

- `--snapshot <sqlite>` (required) — a copy of the old `state.sqlite`. The live database under `--source` is refused.
- `--source <dir>` (default `~/trustme`) — the old instance directory: `agents/<slug>/`, `config/config.json`,
  `avatars/`.
- `--root <dir>` (default `~/.trustme`) — where the new instance reads its files. Must differ from `--source`.
- `--config <json>` (default `~/.local/state/trustme-hoorse/migrate-host.json`) — host-only config:

  ```json
  { "private": { "<agent-slug>": true }, "owners": { "<agent-slug>": "<person id>" } }
  ```

  Every agent belongs to one person: `owners`' choice, else its creator (its first old owner), else the local person.
  A private agent stays shared with its other old owners; any other starts shared with no one. This is the only
  host-specific input; no real names or slugs live in the repository.

## Usage

```sh
# read-only plan: prints per-agent counts, models, sharing, icons, automations and unmapped fields
bun trustme/migrate/migrate.ts --snapshot /path/to/state.sqlite --source ~/trustme --root ~/.trustme --dry-run

# real run (writes the target root)
bun trustme/migrate/migrate.ts --snapshot /path/to/state.sqlite --source ~/trustme --root ~/.trustme

# after the new Trustme instance is running (reads <root>/opencode/config/opencode/service.json)
bun trustme/migrate/apply.ts --root ~/.trustme
```

`apply.ts` skips an icon update when the project already matches and matches automations by name; a missing daemon main
session is reported and skipped (the daemon creates it on first open, so rerun `apply.ts` afterwards).

## What the migrator writes

- `<root>/agents/<slug>/` — complete copy of the old agent folder (memory, files, uploads, inbox, scripts, hidden
  directories), plus `<agent dir>/opencode.json` containing only `{ "default_agent": "<slug>" }`.
- `<root>/opencode/config/opencode/trustme-agents.json` — one Agent entry per old agent keyed by its absolute folder:
  id/name/model/instructions/permissions/browser/google/messageAgents.
- `<root>/daemon/agents.json` — `{ owner, sharedWith }` per agent folder, no `mainSessionId`.
- `<root>/daemon/people.json` and `<root>/daemon/avatars/<id>.<ext>` — people derived from old users, access team/aud
  from the old config, the local person (`local`), service-token principals (Cloudflare Access common names) mapped to
  `e2e`.
- `<root>/daemon/people-instructions.json` — latest per-user personal instructions. INTERFACES.md §9 has no field for
  personal instructions yet, so they live in this host-only file for the daemon to pick up.
- `<root>/migrate/icons/<slug>.png` and `<root>/migrate/manifest.json` — icons and the manifest consumed by `apply.ts`.

Directories are created `0700`; written files are `0600` (copied executable files `0700`). If a target file copied from
an old agent folder already exists with different bytes it is left untouched and reported as kept/conflict.

## Moving a live root to owners

`ownership.ts` moves a root migrated before owners (`{ private, sharedWith }` rows, a `seesAll` person) to them by the
same rule, keeping main sessions: a dry run prints each agent and each person's agents before and after; `--apply` backs
both files up under `<root>/staging/ownership-<time>/` first.

```sh
bun trustme/migrate/ownership.ts --root ~/.trustme [--owner <agent folder name>=<person id>]...   # dry run
bun trustme/migrate/ownership.ts --root ~/.trustme [--owner ...] --apply
```

## Past chats

`history.ts` imports the old chats into the running instance as archived past chats, listed under Past chats in the
agent's chat list and opened read only:

- Each conversation between two clears of an old thread becomes one chat in its agent's folder, titled `Earlier chat ·
  <dates>` (a named thread keeps its name), rebuilt from the old events: people's messages with their person id as
  `metadata.trustme.author`, replies, reasoning and tool calls, results shortened to 4,000 characters. A scheduled or
  agent-sent prompt keeps its sender as `metadata.trustme.legacyAuthor`.
- Each agent also gets one `Earlier history · <dates>` chat, a reply per day listing its runs (their one-line history,
  else their summary) and history lines without a run. This reaches back before the old daemon kept whole conversations.
- The old daemon dropped a thread's events on every clear, so one copy holds only the conversations since the last
  clear. Pass every copy you have, oldest first: rows merge by key and the last copy's version wins. Copies must be in
  rollback journal mode (`pragma journal_mode = delete` on the copy); a WAL copy without its `-shm` won't open read-only.
- Each turn ends with an idle message, as OpenCode ends one; without it the timeline shows the last turn as still
  running.
- Ids derive from the old rows in OpenCode's id shape, so the chats sort by their real dates and a rerun skips every
  chat already there. Imported chats start no turn and no automatic memory check.
- OpenCode's `session.import` refuses a session id that exists, so a chat imported before an importer fix only changes
  by removing it and importing it again (same ids). The import sets `time.updated` to its own time; `time.archived`
  keeps the chat's last message, and Past chats date the chat by it.

```sh
bun trustme/migrate/history.ts --snapshot old-1.sqlite --snapshot old-2.sqlite --root ~/.trustme --dry-run   # counts
bun trustme/migrate/history.ts --snapshot old-1.sqlite --snapshot old-2.sqlite --root ~/.trustme --export ~/.trustme/history
```

`--export` also writes each agent's earlier history as Markdown (`<slug>.md`, 0600).

## Tests

```sh
bun test --isolate ./trustme/migrate ./trustme/opencode-plugin
```

Fixtures use invented people and agents only. The plugin test runs an isolated OpenCode against a fake model and proves
a folder's `opencode.json` `default_agent` is honoured: a session created in the agent's folder with no agent named
sends the entry's instructions to the model.
