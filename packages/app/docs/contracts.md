# NSH app contracts

Hoorse requires a daemon: the app has no mode that talks to OpenCode directly. The Agents rules below are product decisions.

## Model picker

- The wide picker's rail lists providers only. There is no Agents entry, Agents pane or Create Agent row, and the compact (phone) picker has no Agents section.
- The picker opens on the selected model's provider, else the first provider.
- Mode lists permission presets, not Agents. To select a configured Agent, search in the model picker; matches appear under **Agents**.
- **New session** in the sidebar and its shortcut start a chat. Neither creates an Agent.
- There is no Settings › Host › Agents page: Agents are configured in OpenCode's own config.

## Client rules

- Files are read-only. The tree sorts folders first, then by name. Text follows changes on disk in 1,000-line pages; Markdown offers **Preview | Source**. Chat links, file tabs and Files share open, reveal, copy-path and download actions. Zed opens the folder, or the active file when the side panel has focus. Finder reveal and opening with the default app stay in the file menu. The changed-lines pill is informational.
- The sidebar lists top-level sessions; subagents open in their parent's side panel. It groups by status and shows branch, project and host. Older grouping, sort, filter, manual-order and row-item preferences are cleared on load. Paste a session ID, `@session:` mention or link into Command Center to jump to it. Settings › Shortcuts lists fixed bindings. Add project does not clone; New session has no isolation or existing-worktree picker. Automations has detail, run history and Go to session, but no create form.
- Add host opens Direct. Add LAN or encrypted backups under **Saved hosts › host › Addresses**. A host with only encrypted addresses shows why encryption is unavailable. Logs shows host problems only. Settings does not start, stop or restart an external OpenCode service. The daemon supplies catch-up notifications; the dock badge waits for subagents and jobs.
- Rich-text copy preserves strikethrough and `www.` links, drops blocked targets, does not link bare file names and converts soft breaks to spaces.

## Cache and reconnect

- Keep up to 200 opened chats per host for 14 days. Saved pages are shown once the host confirms they are unchanged. On iOS, Android and web, NSH `Storage` is capped at 1 MB per host, with no cached catalog. Writes during streaming are at most once per 10 seconds, with a flush on background or quit. Android backup is off for the whole app, including preferences and drafts, because NSH's backup switch is app-wide; see the [mobile contract](mobile.md).
- While fast reconnect retries run, the host remains Offline or shows its error. Background jobs wait for the stream: no reread on resume, one on reset. Mark the open chat read while it is shown; a settled chat can be acknowledged from cache.

## Session pins

hoorse-oc-plugin (oc-plugin) keeps up to 20 shared pins per OpenCode database ([data model](../../../docs/data-model.md#done-and-pins)). Pin appears only after the first snapshot, and reconnects or subscription failures keep the last pins. Archived sessions are excluded. Pinned rows lead the sidebar and its numbered shortcuts, newest pin first, without **Show more**. Pinning an already pinned chat does not move it. The indicator is labeled **Pinned** for screen readers. Use the row menu, the pointer-only hover button or the **Pin chat** shortcut; there is no Pin action in the session header or Command Center.

## Usage

- **Claude:** Show one usage-limit warning per outage and use the pool's named reset time when supplied.
- **OpenDesign:** Only the daemon reads the control key from `~/.amr/config.json`; the app receives quota through `usage.opendesign.get`, not credentials. It reads while shown and participates in **Refresh all**. A stale daemon reply or failed refresh shows the last known quota; without a reading the section stays hidden. The daemon prefers `profiles.prod`, skips profiles for another host, uses one read at a time, reuses readings for 15 seconds and caps the read at 10 seconds and 256 KiB.
- **Azure:** The app reads estimated costs by host and selected window while the surface, panel and app are visible. Show nothing before a report for that window, including when an older daemon refuses the request; retain a report through later failures. Reports carry the window, request/error/cost totals and read time. Round the cost before choosing display precision. The daemon reads only allowed proxy origins, rejects redirects and caps reads at 8 seconds and 1 MiB.

## Desktop daemon and wire

- The desktop app ships its daemon binary and tracks ownership by `startedAt` across restarts. Its five-second crash check restarts an owned daemon with 0 s, 10 s, 1 min and 5 min backoff. NSH does not use a packaged build's `hoorseChannel` to select the local daemon channel.
- `MIN_DAEMON_VERSION` in `src/core/version.ts` is the oldest daemon the app accepts and supplies core's `APP_VERSION` fallback. Keep it separate from the NSH app version in `nsh.json`.
- Text frames can be compressed. Each non-GET request on the daemon transport uses its own connection. Legacy `server_info.features` is accepted verbatim but is neither sent nor used for capability checks. Unsupported reads take the ordinary read-failure path, not a per-feature upgrade path; the daemon-outdated callout remains separate.
- The app uses the shared protocol. After updating its schemas, run `bun run prepare:protocol`
  from `packages/app` and run the current wire tests under `src/core/client` and `src/core/hosts`.
