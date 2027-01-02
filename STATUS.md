# Status

Read this for the release state and next work. [MEMORY.md](MEMORY.md) owns working agreements;
[UPDATE.md](UPDATE.md) owns release procedures. Rewrite changed sections when work lands; git
history keeps earlier states.

## 0.1.15 (2027-01-02)

Hoorse 0.1.15 (build `101150999`), Hoorse Beta 77 (`101150077`) and all of Trustme (`101150077`) come from one commit, `1686b48d`, after a full gate and
a green run on GitHub. Hoorse and the beta are on the three Macs, the iPad and the S25; Trustme is on its server, two Macs and the S25.
`hoorse-live` is at the same commit on each Mac, each Mac's `opencode.jsonc` has its two edits, and OpenCode was restarted once on each (down about
5 seconds). GitHub has it as `v0.1.15`.

Less code with the same features, on the maintainer's word that old versions and fallbacks can go: 21,539 fewer lines of TypeScript. The
[changelog](CHANGELOG.md) has what people notice; each area's report and the decisions are in `~/coding/hoorse-research/research/loc-2027-01-02`.

- **App, daemon and plugin must be the same version.** A device that missed an update can't connect until it has it.
- **Agents may message other chats** and start new ones with OpenCode's own tools, without asking: no permission rule, the maintainer's word.
  Trustme's helpers keep those tools off.
- **Tried for real:** a message between two real chats.
- **Not tried by hand:** the new look on the iPad and the S25, an app that meets a computer on another version, a helper's icon on Trustme's host, and
  connecting Google there.
- **Known, not fixed:** on the iPad the sidebar reports itself open while hidden at launch, so it takes two taps, and a long host and project line can overlap in its
  sidebar.

## 0.1.14 (2027-01-01)

Hoorse 0.1.14 (build `101141000`) and Hoorse Beta 76 (`101140076`) come from one commit, `4f9af61f`, after a full gate. Both are on the three Macs, the
iPad (a day later, it was locked) and the S25, and both daemons are on 0.1.14. The plugin did not
change, so `hoorse-live` stays at `74e04ff2` and no OpenCode was restarted. Trustme stays on 0.1.11. 0.1.14 shipped twice that day: the first build
(`101140999`, Beta 75) had no new themes, and `v0.1.14` on GitHub moved to the second.

- **Chats open at the bottom after a restart:** the reading place is kept in memory only, for a chat switch and Cmd+R
  ([timeline](packages/app/src/features/timeline/README.md)), and the places older versions stored are deleted at launch.
- **Five themes:** OpenCode Dark (the OpenCode app's dark theme with its own code colours) and Monokai Pro Machine, Octagon, Ristretto and Spectrum, from
  the official editor themes. Left out on request: Monokai Classic. Monokai Pro's two light themes wait for a light Hoorse.
- **Not tried by hand** on the iPad or the S25.

## 0.1.13 (2027-01-01)

Hoorse 0.1.13 (build `101130999`) and Hoorse Beta 74 (`101130074`) come from one commit, `74e04ff2`, after a full gate and a green run on GitHub. Both
went to the three Macs and the S25 (the iPad was locked), and `hoorse-live` is at `74e04ff2` on each Mac (OpenCode was down 3 to 6 seconds on each).
Trustme stays on 0.1.11, so it has neither the corners nor the plugin's fix. GitHub has it as `v0.1.13`.

- **Corners:** a choice of five corner styles in Settings › Appearance ([design](docs/design.md#corners)). Round costs no more work than 0.1.12's look on a Mac.
- **Plugin:** an automatic resume fired while the Claude limit was still on could get lost, which left the session stopped.
- **Archive:** a chat unarchived elsewhere during a reconnect leaves the archive list.
- **Checks and releases are faster.** A small change takes about 1m20s in the gate, every test from scratch about 3m10s (6m30s to 10m before).
  What made it so: a job whose inputs did not change is reused, the app's tests run on a second Mac, the slow files were split, and a test's
  OpenCode uses a third less CPU ([testing](docs/testing.md#ci), [caching](docs/caching.md)).
- **A release is one command,** which checks, builds and installs on every device at once ([UPDATE.md](UPDATE.md)). Its first real run took 1m24s, with
  the tests already green. The plugin step is separate, one Mac at a time.
- **Tests:** 32 that checked nothing of their own are deleted. What is left earns its time, so the next speedup is not in deleting more.
- **Not tried by hand:** the four new corner styles on a real iPad or phone, and in Trustme's own screens.

## 0.1.12 (2027-01-01)

Hoorse 0.1.12 (build `101120999`) and Hoorse Beta 72 (`101120072`) come from one commit, `68c44bfd`, after a full gate and a green run on GitHub. Both
are on the three Macs, the iPad and the S25, and both daemons are on 0.1.12. The plugin did not change, so `hoorse-live` stays at `9e84e9d6` and no OpenCode was restarted. Trustme stays on 0.1.11: nothing here shows in it. GitHub has it as
`v0.1.12`.

- **In:** Work left the side panel. One of the two shows at a time, a phone has a Work sheet, and Work's title has a line under it
  ([Work card](docs/work-card.md), [side panel](docs/side-panel.md)).
- **Tried for real:** the phone's Work sheet on the Android emulator. The Mac and iPad layouts are covered by headless tests only.
- **Still open:** 0.1.11's "Known, not fixed" list below.

## 0.1.11 (2027-01-01)

Hoorse 0.1.11 (build `101110999`), Hoorse Beta 71 (`101110071`) and all of Trustme (`101110071`) come from one commit, `9e84e9d6`, after a full gate with
every job run fresh. Hoorse and the beta are on the three Macs, the iPad and the S25; Trustme is on its server, two Macs and the S25. `hoorse-live`
is at the same commit on each Mac. OpenCode stays 2.7.0. GitHub has it as `v0.1.11` (`01507bee`).

- **In:** the separate panes with Work as its own ([design](docs/design.md#surfaces-and-alignment), [Work card](docs/work-card.md)), New session as
  one box, Trustme's Tidied look and its safer approvals ([Trustme](docs/trustme.md)), and less work in the app, the daemon and the plugin. The
  [changelog](CHANGELOG.md) has the list; each area's report, its review and the speed comparison (`measure/RESULTS.md`) are in
  `~/coding/hoorse-reports/0.1.11`.
- **How a reconnect works now:** a resumed event stream re-reads only what the stream can't say, and a full read follows when the last one is more
  than ten minutes old. What the app holds must stay correct from events alone for that long (`core/stores/reconnect-sequences.test.ts`).
- **To try by hand:** the marks beside a chat with more than 100 prompts, one stop for the keyboard and VoiceOver now (to go back, revert
  `213537b0`, `d4e5da45`, then `78a5b13b`); the message box on the phone and the iPad (the list is in `chat/REPORT.md` there), a long list pasted
  and cut back to a few lines included.
- **Known, not fixed:** the saved session list can be lost when the app is killed while it writes it; a chat created in a folder the app thinks is missing
  stays hidden until the next reconnect; VoiceOver selects a file in the Files tree but doesn't open it; a Trustme step under way can still read and
  write the host's files when the plugin stops in the middle of it; Trustme's Android app is signed with a test key; the Mac start may be about 35 ms
  later than 0.1.10's, cause not found.
- **Filed on NSH:** #9622, a streamed code block is redrawn whole on every update ([issues](docs/nsh-upstream-issues.md)).

## 0.1.10 (2026-12-30)

Hoorse 0.1.10 (build `101100999`) and Hoorse Beta 67 (`101100067`) come from one commit, `77a8823e`, after a full gate with every job run
fresh. Both are on the three Macs, the iPad and the S25. Trustme's server and its apps on two Macs and the S25 are on 0.1.10 from the same
commit. The plugin did not change, so `hoorse-live` stays at `73f4ef3a` and no OpenCode was restarted. GitHub has it as `v0.1.10` (`95db145e`), with
every check that ran there green.

- **In:** spelling underlines on the Mac, a save dialog for downloads on the Mac, "Paste image" on Android, and "No matches" on a phone with the
  keyboard closed.
- **Tried for real:** the first two on AppKit (the dialog in a real window, its file on disk), the other two on the Android emulator. Not on the S25.
- **Filed on NSH:** #9274 (a dialog's percentage height) and #9275 (private certificates on Android) ([issues](docs/nsh-upstream-issues.md)).

## 0.1.9 (2026-12-30)

Hoorse 0.1.9 (build `101090999`) and Hoorse Beta 66 (`101090066`) come from one commit, `73f4ef3a`. It is 0.1.8 on NSH `v0.12.0` (`7b4d3a7`), with
every dependency on its latest but the ones held below. The full gate passed on that commit. It is on the three Macs,
the iPad, the S25 and all of Trustme, and `hoorse-live` is at `73f4ef3a` on each Mac. GitHub has it as `v0.1.9` (`1e473808`), with every check
that ran there green.

- **What NSH 0.12 broke, fixed before the release:** a long dialog on the Mac grew past the window and its buttons left the screen (a
  percentage `maxHeight` is ignored now), and a `Storage` write the disk refuses stopped a host from connecting and a phone from registering
  for notifications (such a write rejects now).
- **What people can see:** JSON keys have the theme's `attribute` colour (orange, italic), 12.5 pt text on the Mac sits 1 px higher, and downloads go
  to 64 MiB. The [changelog](CHANGELOG.md) has the rest.
- **Android refuses a private certificate** (`wss:` to a host whose certificate comes from an authority installed on the phone). NSH gives a packaged app no
  way to allow one.
- **Speed and memory** on a Mac equal 0.1.8's: the same work within 3% in instructions (streaming, tool calls, switching chats), and 62 MB against
  65 MB for the idle app with its helpers, two launches each.
- **Tests:** 0.12's selectors find only what is drawn on screen ([testing](docs/testing.md)). A "not shown" check on a phone can pass because the view is off
  screen; only the files that failed were gone through.
- **Held dependencies:** `effect` 4.1.0 (OpenCode pins it), the plugin's `@types/bun` 1.4.4, `@types/node` 24 and `typescript-6`.
- **Not checked:** 0.12 on a real phone or iPad beyond the install, a 64 MiB download through a real daemon, and a notification through Firebase
  Messaging 26.0.3 on the S25.

## 0.1.8 (2026-12-29)

Hoorse 0.1.8 (build `101080999`, commit `838c8f35`) is on the three Macs, the iPad and the S25, its daemon on the two Macs that run one. Trustme's
daemon, web shell, plugin, Mac apps and Android app are on it too, 10/10 checks. Hoorse Beta is Beta 65 (`101080065`, commit `786dd415`): `packages/` has
not changed since but for a test helper, so it was not built again, and `hoorse-live` stays at `dc81771b` on each Mac for the same reason. The full
gate passed on the release commit. On GitHub it is `main` with the
`v0.1.8` tag. That commit adds tests, documents, GitHub's checks on Linux (4 minutes, no Mac) and the plugin's Linux support to the one the apps were
built from; nothing a Mac, iPad or phone runs differently.

- **OpenCode 2.7.0** (`a31a1dd3`): the app, daemon and plugin are on its API. The plugin and the binary move together: 2.7.0 with the
  old plugin starts Claude without its cc-proxy session. Trustme runs 2.7.0 too.
- **Dependencies** (`22dd4e47`): all on their latest, except `effect` 4.1.0 (OpenCode pins it), the plugin's `@types/bun` 1.4.4 and
  `@types/node` 24, and `typescript-6`. Lucide keeps its old `send` glyph. Not checked
  yet: a notification through Firebase Messaging 26.0.3 on the S25, which has it since this release.
- **Trustme's agents** (`dc81771b`, on its host): attachments are saved in the agent's folder, every Trustme tool is offered directly again,
  `files_list`, `files_move` and `files_delete`, writable folders per agent ([Files](docs/trustme.md#files)). Checked in a live chat with one
  agent. The 11 attachments sent since 18 December that had no file were restored from the messages.
- **Found by the release review and fixed before the release:** two deletes or moves to one name in the same turn lost a file (OpenCode runs a
  turn's tool calls at the same time), and a link swapped in between a check and the change led out of the agent's folder. macOS now
  refuses both in the call that makes the change ([Files](docs/trustme.md#files)). No agent had used either tool before the fix.
- **Known limits:** a `/btw` side thread is known only from its fork's event, so one that goes on after the daemon restarted can show and notify.
  OpenCode 2.7.0 drops a session's title when another of its events is stored in the same moment, and asks again with the next message.
- **Left out:** OpenCode's experimental `session.side.*` (Hoorse keeps its own side chats), and a setting in the app for an agent's writable
  folders, which is set on the host.

Beta 64 (`101070064`, commit `2a0e8ec4`) was on the three Macs from 2026-12-26. It is Beta 63 plus the Work card's icon colours. The gate passed.

- **Work card:** an issue's or pull request's own icon takes its state's colour, and an issue's row has no status in words (the maintainer's
  word).
- **An unfolded link** shows an issue's board status, a pull request's branch and the failing count since the plugin of 2026-12-29:
  `work.state` read them, but its output schema did not name them, so OpenCode dropped them.

Beta 63 (`101070063`, commit `4dcc1d69`) was on the three Macs from 2026-12-26. It is Beta 62 on NSH `v0.11.1` (`9b9260c`), a release of
fixes; no app code had to change. Speed, power and memory on a Mac are within about 1% of 0.11.0, frames at Mac and phone width differ only
in clock times and animation phase, and the Android keyboard test passes on the emulator. Nobody has used it on a real phone or tablet.
"Mark as unread" sends 16 more small updates than on 0.11.0 (the limit in `rows-keys.test.tsx` is now 115); no row is rebuilt, and the
cause is not traced.

Beta 62 (`101070062`, commit `454abf90`) was on two Macs from 2026-12-25. It is Beta 61 with less CPU and memory in the app, the daemon and the host's git. The gate passed. Before/after
frames at Mac and phone width (chat, permission card, reply, tool group, palette) differ only in clock times and animation phase; nobody
has used it on a phone or tablet.

- **App:** a streamed word no longer works out the reply's styles, the tool groups, the Work card's needs and the permission card again
  (31% fewer instructions, 37% with a permission card open; 18% fewer switching chats and in a run of tool calls); a closed command
  palette lists nothing; tool groups, the outline rail and the Mac menu bar redo only what
  changed.
- **The Git totals under the composer** look when a tool or run ends, on focus and every 10 s, not every 2 s
  ([file observation](docs/file-observation.md)). The maintainer accepted that an edit made elsewhere can show up to 10 s late.
- **One hidden chat ready, not two,** on the Mac and iPad (14 to 29 MB), also the maintainer's word. No leak was found.
- **Daemon:** compressed frames prime zlib with 16 KiB (streaming −19% to −26% instructions), and its background git reads start no index
  preload threads on macOS.
- **The plugin's part** is on each host since 2026-12-29: `work.state` takes about
  half the CPU or less.

Beta 61 (`101070061`, commit `25f1fafd`) was on two Macs and the iPad from 2026-12-24; the third Mac and the S25 were away. It is Beta 60
plus the fixes from a check of how the app uses NSH's elements (76 findings, some of them doubles:
`~/.local/state/hoorse/nsh-elements-audit/findings.md`). The [changelog](CHANGELOG.md) lists what changed.

- **Left out:** what only a screen reader user meets (VoiceOver, TalkBack), on the maintainer's word, and the keyboard focus rings some
  controls lack.
- **Left alone:** `Tree.onItemPress` (as in 0.1.7 below); an explicit `focusable` on sidebar rows and menu triggers, which on Android moves
  the focus on a tap (a chat being renamed there may count on that blur); a double press on a Board table column's edge, which shrinks drawn columns to
  their title; `DiffView` for commits, `DatePicker`, `Progress` and `Avatar` in place of our own.
- **Run on:** headless tests, each fix's failing on Beta 60's code first, and the Android emulator for Back (a side chat's fullscreen
  message box, Add project) and the side chat's resting place. Not on a real device: toasts in the sheets, a sheet's footer over the
  keyboard, a tap outside a panel on the iPad, and the password eye with Android's keyboard up.
- **Trustme's fixes** reached its host and Mac apps with 0.1.8.

Beta 60 (`101070060`, commit `0d7829c7`), on every device since 2026-12-23, brought two changes:

- **A selected side panel tab scrolls into view,** its close control included, and stays in view as its title
  grows ([side panel](docs/side-panel.md#tabs)). Run on
  headless AppKit; the iPad simulator ran the scroll on selection, not the title growth. Nobody has watched it on a real device yet.
- **The gate reused app test results it shouldn't have:** it no longer read NSH's newer output, so it recorded no opened files and a
  changed component kept its old pass. Fixed, with every older result dropped; all 445 app test files then ran on Beta 60's code and
  passed. 0.1.7 is not affected: its version bump had made every file run.

## 0.1.7 (2026-12-23)

Hoorse 0.1.7 (the app, the daemon, the CLI and Hoorse Beta) is 0.1.6 on NSH `v0.11.0` (`02c8f4f`, 105 commits after nightly
`58f2f64`), plus the Work card's one-line fence. Its first build, `101070999`, went to every device; the second, `101071000`, adds what
NSH 0.11 offers that fits the app, and the side chat fix below. Outside Trustme's parts, the
daemon, CLI, protocol, client and plugin source is 0.1.6's: only their version moved, so a 0.1.7 app works with a 0.1.6 daemon and every `hoorse-live` checkout stays where it is.

- **Used from NSH 0.11:** `keyboardDismissMode="interactive"` on Android 11+ in the chat, and the Board table's per-column `renderCell`.
- **Side chat on a phone:** its composer rose by the keyboard twice, on iOS and Android, since before 0.1.6. `BottomSheet` now tells its
  content that it stands on the keyboard ([context across sheets](docs/floating-panels.md#context-across-sheets)).
- **Looked at and left alone:** `Tree.onItemPress` (a press would take the composer's focus, and `Tree` can't turn that off), shared
  elements for the image viewer (NSH pairs views in one layout root, and the viewer is an `Overlay`), `assets` in `nsh.json` for the
  beta's bundled CLI (NSH signs helpers with the app's identity, and ours needs its own identifier and entitlements),
  `backgroundClip: "text"` for the tool-call shimmer (ours moves a mask in steps instead of drawing the text again) and downloads past
  8 MiB (`writeFile` still has that limit and no append).
- **Installs:** the root `package.json` runs oc-plugin's `prepare` on every `bun install`. Before, updating an existing checkout across an
  ArkType version kept the old validators and OpenCode could not load the plugin (it happened on Trustme's host on 2026-12-23).
- **Installed (2026-12-23):** build `101071000` and Beta 59 from `0f670b51` on every device: three Macs, the iPad and the S25. The
  daemons were not restarted: they are the first build's 0.1.7.
- **Idle use** (app open and connected, nothing running, 5-minute windows, first build): 0.1.7 equals 0.1.6. CPU and memory equal
  0.1.5's too (0.03% of a core and 57 MiB for the app, 0.02% and 12.5 MiB for the daemon), but since 0.1.6 the app wakes about 0.7 times
  a second instead of 0.45. The cause is not looked for. Two or three runs per version; a hidden app and one with no host were not
  measured.
- **On GitHub** since 2026-12-23, with the `v0.1.6` and `v0.1.7` tags (`v0.1.7` is the second build's commit).
- **Open, for the maintainer:** Samsung's keyboard is untried with the new drag.

## 0.1.6 (2026-12-23)

Hoorse 0.1.6 (the app, the daemon, the CLI and Hoorse Beta) comes from Beta 56 on `beta/0.1.6`. Built from the Paseo
comparison, it has the Git writes and reads, file names, Stop, archive and worktrees, pull request watches, chat sync and
rewind, the composer, copying from an Attention block, OpenCode 2.6.7 as the tested version and NSH nightly `58f2f64`. The
[changelog](CHANGELOG.md) lists them. Visible changes went in without image approval, each in its own commit. `MIN_DAEMON_VERSION` stays 0.1.4, so a
0.1.6 app works with the 0.1.5 daemons and devices that have not moved yet. The cc-proxy pin is 0.1.5's.

- **Installed (2026-12-23):** release commit `594efcd9` on every device: the daemon, CLI and app on two Macs, the app on the third
  (it has no daemon), the iPad and the S25. Beta 57 (0.1.6, build `101060057`) is the beta of the same commit and is on all of them
  but the third Mac, whose open beta is still 52.
- **Going back to 0.1.5** needs the app's data from before the update: 0.1.5 can't draw cached pages and drafts that hold media
  references. The kit's `install.sh rollback` restores both.
- **Plugin:** every Mac's `hoorse-live` runs the release's oc-plugin (`594efcd9` on two, `37f51ce8` on the third, which has the same
  plugin source).
- **Stored media:** `experimental.media_blob` ([stored media](docs/opencode.md#stored-media)) is on for the three Macs (on two of them
  since at least 2026-12-12) and is not in the config template. 0.1.5 apps never asked for references; 0.1.6 apps do, so new screenshots there load
  when their row shows.
- **Trustme** is on 0.1.7 since 2026-12-23 (`956964f5`: its server, web shell and two Macs; its Android app is build `101071000` from `0f670b51`), with its message times and 5.6
  default models.

Two saved-data readers stay by decision: the saved-host rows this build can't read (hidden, written back unchanged:
[connected hosts](docs/connected-hosts.md)) and the registry's row-embedded passwords from older builds.
Hoorse 0.1.5 was released on 2026-12-19, 0.1.4, 0.1.3, 0.1.2 and 0.1.1 on 2026-12-18 and 0.1.0 on 2026-12-17. Later changes
reach the beta train first. Nothing is published from this repository; [UPDATE.md](UPDATE.md) owns building and installing a
release.

**Trustme on 2026-12-21.** PR 2 is on `main` and Trustme's 0.1.1 line: GenUI replay reads a stored `spec`, `patches` or
`edits` that the model sent as a JSON string (OpenCode ran those calls after its input repair, but the card stayed on "This
card is still being drawn."), and Gemini 4 Hydrogen joins Neon and Helium. Trustme's checkout is at `c8509306` (branch
`trustme-0.1.1-oc266`, kept locally), whose generator declares Helium again (the 2.6.6 upgrade's bootstrap had dropped the
hand-added entry). Its hotfix build `101011000` (0.1.1, the release's build plus one) is on the Mac app, the S25 and the
web shell.

**Trustme Clear chat (PR 3, on `main` at `e648302d`, in 0.1.6 and on Trustme since its 0.1.7).** The agent page's chat tabs (the Chats sheet
on a phone) get Clear chat: OpenCode's revert to the chat's first prompt, committed, so the chat keeps its id for its
schedules and the agents that message it. The daemon tells the apps when a main chat's revert commits, so the Dashboard's
last message clears. The same branch fixes the tasks pill after any rewind: a read that failed while an event made it
stale now runs again (`core/ext/resource.ts`). Subagent chats under a cleared chat are not deleted.

| Part                  | State                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| --------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Version               | `0.1.15` in every `package.json` and in `packages/app/nsh.json`; app build `101150999`, beta builds `1011500NN`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| Work card             | The [Work card](docs/work-card.md) is built: the plugin's record, tools, `work.state` and TUI section; the app's card (its wide column also lists the session's tasks), the phone's sheet, header button and Attention block (a `needs_user` item has no badge, push, sound or sidebar status). Watches are built                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| Board                 | The [Board](docs/board.md) is built: a sidebar row after Machine (hideable; its Needs you count in the tooltip), one GitHub project's columns or Table with each issue's pull requests in its card, the item page (a sheet on a phone), Start session from an item, the item writes (project Status, Assign to me, Watch), the Sources sheet, and the Work card's Open on the Board. One host reads for every device (a host that keeps the Board fresh when one is connected: `boardRefresh`, off unless set), through the token in `~/.config/hoorse/.env` (`HOORSE_BOARD_GITHUB_TOKEN`, limited to `HOORSE_BOARD_OWNERS` when set) or the host's own `gh`, and through the plugin's `board.*` RPCs, so the app, daemon and plugin must match; the daemon pushes Board alerts; the Project view needs the `read:project` scope; Trustme builds do not draw its links. Frames: the web target (wide) and the Android emulator (phone) |
| Hidden projects       | Hide (picker, Settings › Projects with Show) and the host's throwaway mark (`temporary`, temp roots and tmp/.tmp/temp segments) leave Hoorse's project lists; sessions stay in History and search. Needs the matching plugin ([data model](docs/data-model.md#plugin-storage))                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| Git (wp/git-features) | Daemon `git.*` RPCs, client, HostTransport and fixtures landed (commit `Daemon git RPCs`): status/diff/branches/commits/commitDiff/stage/unstage/discard/commit/checkout/stash/sync, with e2e + wire tests, plus `git.repos` discovery for nested repos; the fixed Git side-panel tab (always after Files, focused by the pressable composer pill and Repository rows; file list/tree, virtualized unified/split diff, stage/unstage/discard, repo switcher) is built in `features/git`; commit, branch, sync and history are Track C                                                                                                                                                                                                                                                                                                                                                                                                  |
| NSH                   | `v0.12.0` (`7b4d3a7`); pinned in `packages/app/nsh.lock` and `packages/app/nsh.json` ([app guide](packages/app/AGENTS.md#nsh-version))                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| OpenCode              | V2, at the version in [`packages/protocol/src/opencode-version.ts`](packages/protocol/src/opencode-version.ts); installed separately                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| Bun                   | `scripts/bun-version.txt`: a stable release; a bump is a deliberate commit ([bumping Bun](docs/development.md#bumping-bun))                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| CI                    | GitHub-hosted, on Linux: scrub guard, then the oc-plugin and app jobs once cc-proxy is readable; the root jobs run in the local gate ([testing](docs/testing.md#ci))                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| NSH issues in flight  | [docs/nsh-upstream-issues.md](docs/nsh-upstream-issues.md)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |

## Bundled fonts

Geist, Inter and Geist Mono ship in the app as WOFF2 variable fonts under the SIL OFL 1.1, registered before the
first frame, on the Mac, the desktop web app and the Android app ([design](docs/design.md#bundled-fonts), sources and
hashes in [assets/fonts/SOURCES.md](packages/app/assets/fonts/SOURCES.md)). Settings › Appearance's Interface and Code
font menus offer them with no installed-font check on the Mac and Android; the iOS app bundles no font, draws the
system font and shows no font rows. Only the saved choice is registered before the first frame (System registers
nothing): static imports of all three cost every launch ~20–30 ms more on the Mac, and lazy registration after the
first frame swapped fonts visibly (~110 ms later). The package scripts check that the macOS and Android packages hold
the fonts and their licence files and that the iOS packages hold none (`scripts/check-bundled-fonts.mjs`, `--none`;
`scripts/no-bundled-fonts.mjs` adds the `hoorse-no-bundled-fonts` resolve condition to the iOS mirrors' nsh.json).

## Trustme

Trustme is the household's build of the app, built from the same commit as Hoorse with its own identity
([UPDATE.md](UPDATE.md#trustme), [docs/trustme.md](docs/trustme.md)). Work in progress on `wp/trustme-daemon` (the
integration branch), not yet merged into main or released:

- **Daemon:** per-person agents (one owner, explicit shares, archived agents hidden from everyone), activity per agent
  (last message, running, waiting requests, the person's unread count) with `trustme.agent.read`, agent settings and
  creation, and device sign-in (one-time code, redeem on loopback or tailnet only, hashed device tokens, a device-only
  E2EE path, sign-out closes the device's sockets). Deployed to the household host.
- **App:** the sidebar with state groups (track A), agent settings and archive with owner-only edits (track B), and
  the Dashboard with Inbox, Schedules and Today (track C) are merged. The Trustme OpenCode plugin re-reads the agents
  when `trustme-agents.json` changes. Track F (sign in with a code, the built-in Trustme host, Settings → Devices) is
  merged; packaging reads the server from the host-only `TRUSTME_SERVER_FILE`. Track E's Settings (Profile, Providers &
  Google, Archived agents, Devices on every platform, no Host group) is merged with its daemon RPCs; Google sign-in waits
  for the host's OAuth client file. Track D's agent page (header with Files, Settings and chat tabs; the phone chats
  sheet; GenUI from a runtime registry; no Open in Zed, MCP or diff chips, or Ctrl E hint in Trustme's chats) is
  merged. On the web, widget cards load the daemon's `/genui/frame` by URL (size, prompts and links reach the app);
  the live web shell needs a rebuild to get it.

- **Web shell:** built by `trustme/web/build.mjs` with the Trustme manifest, PWA manifest/icons and `sw.js`; reads
  `/trustme/bootstrap.json` and dials `/ws/e2ee` with the pure-JS noble primitives (no plaintext fallback). The
  headless test against a fake daemon passes. The early deploy ships Hoorse's projects-as-agents UI.
- **Packaging:** `--trustme` works for macOS, Android, iOS device and iOS simulator, with optional `--beta-build N`;
  Android install-over checks the signing certificate first and never uninstalls, and the iOS script never installs on
  the iPad. Android notification icon and colour for both channels are in `ext/hoorse-push`.
- **Open:** the device path through the tunnel waits for an Access bypass on `/trustme/device/*`; until then native
  apps sign in over the tailnet only. Web Push subscription is blocked on contract additions (bootstrap VAPID public key and a Web Push
  subscription register/unregister RPC; the Expo token RPCs do not fit). The shell awaits the daemon static route and
  CSP from the daemon track; the Dashboard/agents UI comes from its track. The
  beta-train wiring for Trustme is proposed but not applied to the Hoorse Beta train scripts.

## Open decisions

- **Board:** a host's reader account is the token in `~/.config/hoorse/.env` when one is set and otherwise whatever `gh`
  has active there (no account picker; the Sources sheet says "gh auth switch") ([Board](docs/board.md)).
- **Quiet single-session archive RPC:** a new additive oc-plugin method could inspect and
  commit a quiet single session under the same archive/admission locks, removing one round trip and
  the duplicate inspection when no confirmation is needed; the app would use it only when the
  inspection requires no confirmation and keep `sessions.archive` for confirmed paths. Not
  implemented: it needs a coordinated plugin, protocol allowlist and app change across the pinned
  dependency.
- **Predictive back (Android):** NSH needs no toggle (the manifest already opts in): the system plays
  back-to-home only while the window holds no Back callback, and the app always held one at the root. Now a task the
  launcher started registers none there, and Back above the root (drawer, sheets, Settings subpages, route
  history) is unchanged ([Android Back](docs/android.md#hardware-back)). Checked on an Android 16 emulator
  with an edge swipe: the Welcome screen (the root with no host) plays the system animation, an `am start -n` start
  still backgrounds with its state, and Settings subpages pop. Open: a thumb gesture on a phone, a real notification
  start, and the root session list with a connected host (headless runs cover it); the app has one activity, so no
  cross-activity animation exists to check.
- **Keyboard dismissal on touch:** a flick toward older messages closes the keyboard (the release classifier), and on iOS and
  Android 11+ a drag that reaches the keyboard takes it along (`interactive`). A drag above it keeps it, also on older Android.
  Open: a thumb on glass (the emulator used `adb` gestures) and Samsung's keyboard.
- **Android phone checks:** on 2026-12-17 the emulator (API 36, Gboard) passed emoji, Turkish
  letters, autocorrect and the composing-word commit, app switch with a draft, rename, Settings
  and Add host fields, Back through Settings subpages and Settings search, reopening from the
  recents card, and insets in Settings and sheets. Still to confirm on a physical phone: the
  vendor IME with the same inputs, gesture Back, and real cutout insets.
- **Plugin bundle for an AOT OpenCode:** the plugin's in-process code loads from disk interpreted, about 110 ms of
  CPU once per process: every folder shares that copy. One minified bundle would take 45 ms, but the live checkout could
  no longer be edited in place. Not pursued ([why](docs/opencode.md#plugin-code-in-an-aot-opencode)). The plugin's own
  process (`claude-launcher`) is an AOT binary.
- **OpenTunnel** stays on hold; Cloudflare tunnels stay the documented backup route. Revisit when
  opentunnel.xyz publishes terms, `@opentunnel/client` reaches 1.0 and its connection resets are
  fixed.

## Accepted limits

- **Concurrent writers:** config writes lack a lock shared across independent OpenCode processes.
  See [config ownership](docs/opencode.md#config-and-plugin).
- **Project catalog:** same-directory rows fold in the app without a Git or Location probe.
  Native IDs remain intact. For aliases and worktree grouping, see the
  [data model](docs/data-model.md#plugin-storage).
- **Accounts:** a cold Claude model probe can precede plugin setup. Claude placement and quota
  belong to cc-proxy. See [accounts](docs/accounts.md).
- **Config forms:** deleting individual fields or environment/header keys can require removing
  and recreating the entry. Clearing a defined prompt writes an explicit empty prompt.
- **Snapshot recovery:** busy resources can exhaust bounded recovery while prior data stays
  visible. Completion-metadata repair covers the latest native page. See
  [timeline synchronization](docs/timeline-sync.md#snapshot-recovery).
- **Local daemon management:** the app must be connected to the daemon that is actually running;
  cached host information is not enough.
- **Desktop package:** the Mac app is signed, not notarized, and installed by copy. There is no
  updater feed.
- **Beta push:** Hoorse Beta's Android push is unverified until it is tested on a device
  ([UPDATE.md](UPDATE.md#hoorse-beta)).
