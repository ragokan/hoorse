# Git

The side panel's **Changes** tab: a closable tab kind (`registerPanelTabKind`, kind `changes`, one
per panel through `CHANGES_RESOURCE_KEY`), opened by the composer's `+N −M` pill (or by a caller
through `openChangesTab` / `openRepository`). It shows the repositories in or around the session
folder, the selected repository's uncommitted files grouped Staged / Changes / Untracked, and the
selected file's diff. Commit box, branch button, sync actions, history and commit diff are
**Track C's** components, mounted through the slots in `contracts.ts`; when they are not
registered the tab shows a compact commits-ahead list and leaves the toolbar to the repo switcher.

```ts
registerGitFeature(); // src/features/index.ts, after the fixed tabs
```

## Files

- `register.tsx` — registers the `changes` tab kind (title "Changes", icon `git-branch`, resource
  key `CHANGES_RESOURCE_KEY`, persisted, closable).
- `changes-tab.tsx` — the one owner of the selected repository (`state.ts` per panel scope). Reads
  `git.repos` for the folder, `git.status` for the selected root, `git.commits` for the commits
  ahead (the "ahead" part of the pill's numbers). Applies an explicit `target.repoRoot` once (from
  the pill or `openRepository`); the repo switcher can then choose another repository. Re-reads on
  host events and reconnects (`refetch` keeps the current value on screen, so a list does not blank
  on each event).
- `changes-body.tsx` — toolbar, repo switcher (UI `Select` when several repos), the branch-mode
  summary ("Uncommitted changes" and "Commits ahead of base", each with its own counts), the list
  rail (wide columns ≥ 720 pt) and the diff pane (wide: side by side; narrow: tap a file to drill
  in, Back returns to the list), file actions (Stage / Unstage / Discard changes / Delete file /
  Open file), Track C slots.
- `file-list.tsx` — NSH `List` over a plain array of grouped rows or tree rows (stable keys),
  section headers with Stage all / Unstage all, tree toggle on wide rails.
- `diff-view.tsx` — parses one bounded `git.diff` patch into an NSH `List` of rows: unified (phone)
  or split (wide columns), Wrap lines, Hide whitespace (server `ignoreWhitespace` re-read plus a
  local filter), Collapse diff, Refresh; states loading, error + Retry, binary, too large
  (512 KiB / 4000 lines), no text changes, host not connected.
- `repo-switcher.tsx` — the repository `Select`: label, branch, changed count; rows show branch,
  changed count, submodule badge; changes first, containing repository first among ties.
- `logic/` — pure helpers: `diff.ts` (patch → rows), `whitespace.ts`, `files.ts` (status grouping,
  tree rows, totals), `repos.ts` (repo totals = uncommitted + commits ahead, ordering), `pill.ts`
  (the composer pill's multi-repo sum).
- `state.ts` — per scopes selection (repo root, file, section) kept outside the component so a
  retained tab keeps it.
- `contracts.ts` — the interface with Track C: tab kind constants, `changesTarget`,
  `openChangesTab`, `openRepository`, `GitChangesContext`, the five component slots and
  `gitDialogs()` (`confirmDiscard` falls back to the UI confirm dialog; a discard never runs
  without an explicit confirmation).
- `dev/` — the fixture entry and tests: `changes.test.tsx` (headless app tests), the two `*.screens.test.tsx` frame tests and
  `logic.test.ts` (pure helpers).

## Composer pill

`features/composer/tracks/diff-stat.tsx` keeps its geometry (29.4 pt pill, mono +N −M) and is now a
`role="button"` with the same hit slop as the other track pills. It calls `openChangesTab` with the
session scope and lands on the only repository with changes when discovery says there is one.

The pill's numbers are branch-mode totals per repository: uncommitted working-tree changes plus
commits ahead of the base (`git.status` + `git.commits`). OpenCode's native `vcs.diff` single-folder
read stays for a folder that is exactly one repository's root; for a folder holding repositories
(or a subfolder of one) discovery runs first and the pill sums the repositories' own totals instead.
A folder with no git provider at all (a parent of checkouts) therefore still gets a pill.

## Tests

Run from `packages/app` with `nsh test`:

- `src/features/git/dev/logic.test.ts` — parsePatch, unified/split rows, hideWhitespace, groupFiles,
  tree rows, repo totals, initial repo choice.
- `src/features/git/dev/changes.test.tsx` — pill → Changes tab, list and diff, stage/unstage/discard
  with confirmation, diff controls, nested repositories with switcher and summed pill, explicit
  repo root, offline, not-a-repository, phone drill-in, stage/unstage all by section, tree
  presentation, binary / too-large / empty / error diff states, repository and status errors with
  Retry, truncated discovery, hide-whitespace refetch, the pill landing on the one changed repo and
  Track C's history opening a commit diff.
- `src/features/git/dev/changes.screens.test.tsx` — Mac frames (`nsh test --target macos`, sidebar open
  and hidden; frames in `artifacts/git-changes/`).
- `src/features/git/dev/changes-phone.screens.test.tsx` — phone frames (`scripts/device-test.sh android …`;
  frames in `artifacts/mobile/android/changes-phone-*.png`).
- `src/features/composer/dev/tracks.test.tsx` — the pill's geometry and that it is a button.
