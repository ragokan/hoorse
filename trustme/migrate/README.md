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

## Tests

```sh
bun test --isolate ./trustme/migrate ./trustme/opencode-plugin
```

Fixtures use invented people and agents only. The plugin test runs an isolated OpenCode against a fake model and proves
a folder's `opencode.json` `default_agent` is honoured: a session created in the agent's folder with no agent named
sends the entry's instructions to the model.
