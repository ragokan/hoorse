# Git

The side panel's fixed **Git** tab: the `changes` tab kind (`registerPanelTabKind`, kind `changes`)
that the shell maps to the fixed `git` tab after Files (`GIT_TAB_ID`), so it is always present, not
closable and shown on every folder and session panel. The composer's `+N −M` pill and the Work
card's Repository rows focus it through `openChangesTab` / `openRepository` instead of adding a
closable tab; a saved panel holding the old closable `changes` tab migrates to the fixed tab on
load. It shows the repositories in or around the session folder (or "Not a Git repository"), the
selected repository's uncommitted files grouped Staged / Changes / Untracked, and the selected
file's diff. The history and the commit viewer show a rename as one file (`old → new`) and a merge
against its first parent, whatever the user's git settings say. Commit box, branch button, sync actions, history and commit diff are
**Track C's** components, mounted through the slots in `contracts.ts`; when they are not
registered the tab shows a compact commits-ahead list and leaves the toolbar to the repo switcher.

```ts
registerGitFeature(); // src/features/index.ts, after the fixed tabs
```

## Files

- `register.tsx` — registers the `changes` tab kind (title "Git", icon `git-branch`, tooltip
  "Changes, commits and branches"; the fixed tab after Files).
- `changes-tab.tsx` — the one owner of the selected repository (`state.ts` per panel scope). Reads
  `git.repos` for the folder, `git.status` for the selected root, `git.commits` for the commits
  ahead (the "ahead" part of the pill's numbers). The daemon counts them from the pill's default
  branch (oc-plugin's `defaultBaseRef`; `origin`'s copy first when a remote has no HEAD, so unpushed
  commits stay listed) and sends the net lines as `total`; with an older daemon the tab sums the
  commits, which counts a line rewritten twice two times. An explicit repository root (from the pill or
  `openRepository`) is set as the scope's selection before the tab focuses; the repo switcher can
  then choose another repository. Reads only while the tab is active and the app is visible. Re-reads on
  host events and reconnects (`refetch` keeps the current value on screen, so a list does not blank
  on each event).
- `changes-body.tsx` — toolbar, repo switcher (UI `Select` when several repos), the branch-mode
  summary ("Uncommitted changes" and "Commits ahead of base", each with its own counts), the list
  rail (wide columns ≥ 720 pt) and the diff pane (wide: side by side; narrow: tap a file to drill
  in, Back returns to the list), file actions (Stage / Unstage / Discard changes / Delete file /
  Open file; discard under Changes keeps staged edits, under Staged it goes back to HEAD; a rename is
  two paths, so its diff, Stage and Unstage name both and its header reads `old → new`), Track C
  slots.
- `file-list.tsx` — NSH `List` over a plain array of grouped rows or tree rows (stable keys),
  section headers with Stage all / Unstage all (Stage all leaves conflicted files), tree toggle on
  wide rails.
- `diff-view.tsx` — shows one bounded `git.diff` patch on NSH's native `DiffView`: unified (phone)
  or split (wide columns), Wrap lines, Hide whitespace (the server's `ignoreWhitespace` re-read, whose
  patch has no whitespace-only change), Collapse diff, Refresh; states loading, error + Retry, binary, too large
  (512 KiB / 4000 lines), no text changes, host not connected.
- `repo-switcher.tsx` — the repository `Select`: label, branch, changed count; rows show branch,
  changed count, submodule badge; changes first, containing repository first among ties.
- `logic/` — pure helpers: `files.ts` (status grouping,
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

A commit or sync that fails after you have switched repository raises a toast that names its
repository; the lines under the box and the buttons belong to the selected one.

Over 5,000 changed files the daemon lists the first 5,000 and says `truncated`: the tab shows a
notice and keeps working on them. The counts are of the listed files.

The commit box shows a "Stashed changes" row with Restore on a branch that "Stash & switch" left
changes behind on. It is read after the app's own Git work and on a change of branch, not on file
writes, so a stash popped in a terminal leaves the row until then; Restore says it is gone.

## Composer pill

`features/composer/tracks/diff-stat.tsx` keeps its geometry (29.4 pt pill, mono +N −M) and is now a
`role="button"` with the same hit slop as the other track pills. It calls `openChangesTab` with the
session scope and lands on the only repository with changes when discovery says there is one.

OpenCode's native `vcs.diff` single-folder read stays for a folder that is exactly one repository's
root. For a folder holding repositories (or a subfolder of one) a reader (`logic/pill.ts`) sums the
repositories' **uncommitted** lines from `git.status`; the pill never reads commits, so commits ahead
of the base count in the single-repo pill but not in a folder-of-repositories sum (the open Git tab
shows them, labelled). A folder with no git provider at all (a parent of checkouts) therefore
still gets a pill. A change the status probe sees during the first `vcs.diff` reads it again once
that lands.

The reader is bounded because a folder like `~/coding` holds dozens of repositories and the pill
is live in every visible folder:

- It exists only while the folder is visible (the data-demand gate): nothing is read while the app is
  hidden, and one fresh read (discovery + a sweep) runs on return.
- `git.repos` runs on start, on branch/plugin/worktree events, on a reconnect and every five minutes
  (the daemon's discovery cache), never for a file write. A repository added or removed shows by then.
  Between scans the daemon reads a repository's branch and changed count again once they are 15 s old.
- File writes (`filesystem.changed`) are coalesced: one `git.status` sweep 2 s after the last write
  and at most 10 s into an unbroken stream. A sweep reads the repositories known to be dirty, then a
  rotating slice of at most six clean ones (16 reads a sweep, four at a time, 32 repositories a folder).
- The Git tab and Track C's components (`shared.ts` `useGitEvents`/`gitSource`) read only while the
  tab is shown and the app is visible. File writes re-read the working tree's status after a burst
  (1 s / 5 s: the tab, the commit box, the sync actions) and the commits on a slower beat (5 s / 30 s:
  the tab's ahead summary and the history section; a commit made outside the app shows no event of its
  own). Branch and plugin events re-read at once; the branch list and a commit's diff ignore file writes.
- OpenCode 2.6 sends no event when an agent writes a file, so a tool that succeeded or a run that
  ended in that folder counts as a file write (`agentWorkedIn`). Tool events reach the app only for
  the sessions it follows; a subagent's edits show when its run ends. A commit or an edit made outside
  OpenCode shows at the next of these, on Refresh, when the tab is shown again, or when a file is chosen
  (or the phone goes back to the list): the tab reads the status once, and the rest only if the answer
  differs from what it shows. A daemon whose commits answer
  has no `total` runs three git processes a commit, so there a tool re-reads only the status and the
  history waits for the run to end (`readsHistoryAfter`). The tab does not poll: a
  `vcs.status` probe like the pill's would cost 4 to 5 git processes every two seconds.
- The surfaces ask for the same status and history in one moment; the daemon answers reads that
  arrive within 200 ms of each other from one run, and drops them at any change (`service.ts`).

## Tests

Run from `packages/app` with `nsh test`:

- `src/features/git/dev/logic.test.ts` — groupFiles,
  tree rows, repo totals, initial repo choice.
- `src/features/git/dev/git-tab.test.tsx` — the fixed Git tab row (Files, Git, +), no close control,
  the pill focusing it without a duplicate, the non-repository empty state and no git reads while
  unselected.
- `src/features/git/dev/changes.test.tsx` — pill → Git tab, list and diff, stage/unstage/discard
  with confirmation, diff controls, nested repositories with switcher and summed pill, explicit
  repo root, offline, not-a-repository, phone drill-in, stage/unstage all by section, tree
  presentation, binary / too-large / empty / error diff states, repository and status errors with
  Retry, truncated discovery, hide-whitespace refetch, the pill landing on the one changed repo and
  Track C's history opening a commit diff.
- `src/features/git/dev/changes.screens.test.tsx` — Mac frames (sidebar open and
  hidden; frames in `artifacts/git-changes/`).
- `src/features/git/dev/changes-phone.screens.test.tsx` — phone frames (`scripts/device-test.sh android …`;
  frames in `artifacts/mobile/android/changes-phone-*.png`).
- `src/features/git/dev/pill-reads.test.tsx` — the read counts for a folder of 30 repositories under a
  stream of file writes (a controlled clock): no commits, no discovery, a bounded sweep, nothing while
  hidden, commits only for branch events in the open tab.
- `src/features/composer/dev/tracks.test.tsx` — the pill's geometry and that it is a button.
