# Composer

The session composer: the growing input, Send / Stop / Steer / Queue, the queued prompts, the controls row
(attach, model, thinking, speed, mode), the `@` file, leading `/` command, `$` skill and `#` issue completions, per-session drafts,
prompt recall and the dock slot above the input (the session's notices and question bar). The New session screen
(`src/features/new-session`) reuses its pieces.

## Using it

```tsx
import { Composer } from "../composer";

<Composer hostId={hostId} sessionId={sessionId} dock={<Notices />} onSent={scrollToBottom} />
```

| Prop | |
|---|---|
| `hostId`, `sessionId` | The session. Changing either remounts the composer with that session's draft. |
| `dock?` | Rendered above the queued prompts and the input with the track pills' clearance (`COMPOSER_PILL_CLEARANCE`, 8) when it holds content; empty, it cancels the column's 12 gap and takes no room (session/screen.tsx puts its notices here). |
| `autoFocus?` | Focus the input on mount. |
| `onSent?` | Called after a prompt goes out (the timeline follows to the bottom). |
| `onTracksChange?` | Reports whether the track rail above the editor shows. The stream uses `composerTrackTailClearance()` (52 wide, 60 compact) and `composerTrackControlClearance()` (40 wide, 44 compact; a pill is 24 tall, 28 on touch) for its tail and Scroll to bottom control. |
| `fullscreen?`, `setFullscreen?`, `inlineCapacity?` | The screen owns placement and capacity via `useComposerDock()`. It keeps the editor mounted across fullscreen and reserves the inline dock's lane behind it in a session. |

While mounted, the composer registers these actions (`actions.ts`); **the timeline must not register them**:
`message-input.focus` (⌘E), `message-input.model-toggle`, `message-input.effort-cycle`,
`message-input.mode-cycle`, `session.interrupt` while the session runs, and `session.background` when the running
turn is waiting on a foreground shell. ⌘E first gives the chat's pane the
focus (`usePaneFocus().focus()`), so it brings the focus back from the side panel. It sets the focus scope
to `"message-input"` while the input has focus.

Startup registration: the package's single register function is `registerNewSessionFeature(core)` in
`src/features/new-session` (called from `src/features/index.ts`). It registers the `new` screen and the
handler for `composer.add-file` (Add to chat) for every session's draft, mounted or not.

### Session actions and fresh drafts

- The mounted `Composer` registers the session's inline error surface. Run rewind, fork, and other
  session operations with `runSessionAction(ref, label, work)` from `src/app`. For a standalone
  error use `showComposerError({ hostId, sessionId }, error)` from this feature. The order is command
  error, session action error, then failed prompt. The next send clears the command and action errors.
- `prepareNewSessionDraft({ hostId, folder, attachments?, setup? })` saves a new, empty draft with
  the supplied files and Agent/model/permissions and returns its `RouteOf<"new">`. Navigate only
  after the promise resolves. `/clear` uses this export; see the New session README for the
  transcript-fork call in `src/features/session/turn-actions.ts`.

### The queue

The track above the input lists the queued prompts and, while no turn runs, each steer a turn ended
without (`SessionTimeline.unsent`), marked **Not sent yet**: Send now and Remove, and the disabled
Edit. Queue first counts queued prompts only. What leaves a steer behind is in
[agent lifecycle](../../../../../docs/agent-lifecycle.md#execution).

### Picker and tracks

- A folder's model and Agent lists follow OpenCode's events only while a view holds the folder, so a chat reads an
  old list again as it comes to the front (older than a minute) and as its picker opens (older than 5 s).
- The wide picker is NSH's `Command`: one 368 pt list with a heading per provider (its mark and the
  models it shows). The highlight opens on the selected model, else the first row. Search spans all
  providers and the configured Agents, including folded models tagged **Older**; the app ranks it
  (`filterable={false}`), since Command's own filter matches substrings only. Command owns the
  arrows, Enter and what a screen reader hears; Escape clears the query, then closes.
- **No Agents entry and no Create Agent** (a product decision): the list shows providers only, and the Agents pane (its heading,
  the edit pencil and Create Agent) is gone. A configured Agent is reached by searching for it. `New agent`
  in the sidebar and the shortcuts still starts a new chat and is unaffected.
- The toolbar measures its available width: carets, labels and then individual controls give way
  as the pane narrows. The folded trigger opens **Select model**. **Model** opens the accordion with
  search at the bottom; **Thinking**, **Speed** (for models with tiers) and **Mode** are on the first
  page. Escape clears the search, goes back to the first page, then closes.
- The display-only `+N -M` pill uses Core's `host.git.activatedInfo` to check for Git and
  `host.git.diffStat` for branch totals. While visible it probes the working tree every 2 seconds
  and on filesystem events (`host.git.statusProbe`, `vcs.status`: counts without patches) and reads
  the totals again only when that status changes, on VCS and worktree events and stream resets, and
  every 5 minutes.
- Tasks use the full-history todo read, seeded from the loaded transcript (`createSessionTasks`, which the Work column's
  and the phone's Work sheet share: where the card has the tasks `tasksInWork` leaves the pill out, see
  [the Work card](../../../../../docs/work-card.md#tasks)). Background jobs come
  from the session's job inventory and include work launched for subagents. Any running job keeps
  its subagent working. Expanded shell output reads only new bytes after the initial tail and
  follows while the reader is at the end.
- A Code Mode script's row has **Open**: its code and, once it ends, its output in the app's `Dialog` (a bottom
  sheet below 600 pt), drawn by the timeline's script view (`ToolCallDetailsContent`). The job record holds
  neither, so both come from the session's messages: the `execute` call that carries the job's id in its
  metadata, and the `<background-result kind="codemode">` notice OpenCode adds when the script ends
  (`core/model/script-job.ts`). A call older than the loaded messages is found by paging back, newest first,
  up to 1000 messages (`core/stores/script-job.ts`). OpenCode reports no output while a script runs, so a
  running script's dialog says it comes when the script finishes. Shell rows keep their disclosure and have no Open.

### iPad and Android

- The window becomes compact below 600 pt. Native iPad and Android use the shared touch sizing
  at any width, with a one-and-a-half-line minimum editor on phones (two elsewhere; New session asks for three), a 44 pt toolbar and 32 pt Send and Stop discs, each with a 44 pt touch target. Native
  Return inserts a newline. Long-press Send uses the alternate send action when there is one.
  Send and Stop are src/ui's touch `DiscButton`; Send's contact (`onContact`, `held`) keeps it in place
  while a finger is down, as `composer/input/send-contact.ts`.
- The compact editor caps its input at 160 pt and the inline dock at 60% of the available space.
  Drafts that wrap beyond two lines can expand to fullscreen. The same editor keeps its draft
  and selection; Android Back exits fullscreen. The native dock and transcript use the keyboard
  geometry in `src/app/platform/keyboard-shift.tsx`. On iPad the lift is applied to layout so
  NSH's automatic keyboard avoidance sees the editor's position.
- Compact Agent settings use 80% / 90% bottom-sheet detents. The catalog and bottom search
  share the same pages with the folded dialog in a narrow pane of a wide window. Back clears
  search, returns to settings, then dismisses. The compact track rail scrolls horizontally;
  the track panels open as sheets. The context meter opens details on press.
- `Picker.pickImages` requests compatible photos with a 2,000 px longest edge and 0.85 JPEG
  quality. `Picker.pickFiles` gets the remaining byte budget. The same Core preparation checks
  the combined 4 MiB total before uploads and draft updates.
  - OpenCode sends a model PNG, JPEG, GIF and WebP only and drops other images without a word, so HEIC, TIFF, AVIF
    and BMP are converted to PNG first (`image-convert.ts`: the platform decodes, an offscreen canvas encodes).
    macOS and iOS decode all four; Android has no TIFF decoder and reads AVIF from Android 12. An image the device
    cannot decode is refused by name and the rest of the selection attaches. A headless test run renders no canvas,
    so tests of the conversion pass their own converter. The connection is not checked again after a pick or a
  paste (a phone's picker can outlast it): files that go inline attach, and a failed upload names its file in the
  attachment error. A paste inserts its text natively and
  forwards native raster image bytes. The Mac's own paste would also type the names of files copied in Finder, so
  there the input only reports the paste (`pasteBehavior`) and inserts the text with `insertText`, unless the text
  just names the pasted files (`namesPastedFiles`). A folder dropped or pasted from this device is sent by its path,
  like an `@` folder, so it needs a host on this machine; on another host it is left out, the composer says so, and
  the files beside it attach. On iOS and Android, **Paste image** reads the system clipboard
  on demand; pasting an image from the keyboard works too.

### Add to chat (`composer.add-file`)

`add-to-chat.ts`, from session/screen.tsx `onAddToChat` → session/attachments.tsx `folderDrop`:

- `HostStore.attachFolderFile` reads the file through the folder service: the whole file or a line
  range, at most 4 MiB, inlined at 256 KiB or less and uploaded above that.
  - The pill's subtitle and the prompt's file name are `path` or `path · start-end`.
- The file goes into the session's draft (`draftForAttachment`), which keeps its saved checkpoint.
  - An open composer's draft keeps its prompt.
  - A new draft refuses to send until a composer adopts it.
- A mounted composer for that session takes the focus.
- While a file is being read (here, an `@` mention or a Files-tree drag), the draft does not send and New session
  does not Create: `attachWhenRead` holds it until the file is in or the read has failed.
- When a read fails, the draft shows the attachment error.
- An unknown host returns false.

@-mentioned files now take the same path (`attachFolderFile`); @-mentioned folders use `attachDirectory`.

### Storage keys

| Key | |
|---|---|
| `@hoorse:draft:["<hostId>","<sessionId>"]` | The draft checkpoint (text, files, selection). Storage holds 5 MiB for the whole app, so no attachment's bytes are in it: each is written once to a file under the data folder (`draft-images/<attachment id>`) that the checkpoint names, an inline attachment's data or a large image's preview. A file is removed only after a checkpoint that no longer names it is saved; files no draft names are removed when drafts load. A refused write leaves the checkpoint saved before and says so in the composer. A session's `session.deleted` event removes its draft; a deletion this device never hears of leaves it. Where there is no data folder (the web), the checkpoint holds inline data and a restored large image has no preview. Checkpoints written before the files still load, and move to files on their next save. |
| `@hoorse:queue-cleanup:["<hostId>","<sessionId>"]` | Queue first's cleanup journal: the queued prompts still to cancel after their copies were admitted. |
| `@hoorse:composer-model-speeds` | The speed tier last chosen per standard model (`{ state, version: 0 }`). |
| `@hoorse:new-session-preferences` | The Agent/model a new session was last created with, per host (`../new-session/preferences.ts`); the Mode is never stored. |

## Layout

- `Composer.tsx`: the composer and the Send / Stop / Steer / Queue controls.
- `draft.ts` (draft store, submission, retry), `draft-checkpoint.ts` (its record and files on the device), `controls.ts` (resolved selection), `completions.ts`,
  `attachments.ts`, `actions.ts`, `insert-command.ts`, `add-to-chat.ts`, `queue-first.ts`, `submit.ts`,
  `client-commands.ts`, `side-question.tsx`, `speed-preferences.ts`, `host-adapters.ts` (the `/` and `$`
  catalogs), `hash-links.ts` (the `#` picks and a send's links) and `archive.ts`.
- `logic/`: pure logic (state, geometry, labels, recall, autocomplete, mentions, native and client commands, model
  picker view, folding and speed, context window, queue).
- `ui/`: the message input, queue track, dock, toolbar, agent controls, model picker, compact settings, completions
  popover, attachments and context-window meter.
- `tracks/`: the pill rail above the input (tasks, subagents, parent, MCP, background jobs, script dialog and
  diff stat).

## Verification

The tests use `createFixtureCore()` via `dev/Entry.tsx`. Its FakeTransport records requests in
`@hoorse:dev/composer-calls` and the current route in `@hoorse:dev/composer-shown-route`. Run
`nsh test <file>` one file at a time. For screenshots, run the screenshot files with
`nsh test --target web <file>` (the fixtures use `platform: "macos"`).

| File | Covers |
|---|---|
| `dev/composer.entry-a.test.tsx` (composer.test, focus-hint and draft-toggle describes) | Send, newline and the Enter shortcuts, Stop, queue delivery, recall, draft persistence, focus hint and dock; rewind failure renders the red inline alert and clears on send |
| `dev/composer.entry-b.test.tsx` (controls, phone-model-list and picker-list describes) | Wide list geometry (a heading per provider: no Agents entry, no Create Agent), cross-provider and Agent search (a configured Agent is reached through search), model selection, Thinking, Mode, file/image attachments, lightbox, context meter (an OpenAI model's details show no account usage), Add to chat |
| `dev/composer.completions.test.tsx` (completions describe) | `/` lists commands only, filter, press picks, send → `/command`; Up/Enter/Escape; `$` lists skills, Tab inserts `$id `, the prompt attaches it at its mention; `$5`, `$HOME`, `US$x` and `$x` in code stay text; no `$word`, no skill read; `/` only at the start; an unknown leading `/name` goes out as a command; Escape closes the `$` list; `@` file search, pick inserts the path and attaches the file read through the folder service (inline) |
| `dev/composer.completions.test.tsx` (`#` describe) | `#` lists the open issues and pull requests (fixture `@hoorse:dev/composer-hash`), digits narrow by number, words by title, a draft says so; a pick inserts `#N ` and the send adds its address with no lookup; Tab and Escape; a typed `#N` is linked when one repository has it and goes as typed with two, none, an unsure lookup or no `gh`; a heading, `C#`, `a#b`, a URL fragment and code are text with no lookup; two repositories name theirs and keep each pick's address; no `gh`, no repository and no such number say so; 44 pt rows on the phone |
| `dev/composer.completions.test.tsx` (client-commands describe) | The app's commands first in the list, aliases; /account explains and clears; /btw and /side validate; /btw asks `session.generate` and opens the side question tab (Send to main chat); /side forks into a Side chat tab; /exit from the list archives at once; /clear archives and opens a fresh draft in the project with its model; `/exit now` goes to the agent; /compact from the list (`session.compact`, draft cleared) and sent mid-turn (the toast) |
| `dev/composer.entry-a.test.tsx` (queue-first describe) | Queue first admits ahead of the queued prompt and cancels the original; Alt+Enter while running, steer when idle; refuses a native command, and any leading `/name` without reading the catalog; failed cleanup shows its note and Retry |
| `dev/model-picker.test.tsx` | Wide keys and Older models; narrow settings and accordion (no Agents section), bottom search, three-stage Escape, keyboard toggle, Thinking/Speed/Mode picks, and remembered speed; the view logic without an app: the picker opens on the selected model's provider (else the first), the phone's sections list providers only, the Mac's list is every provider under its heading, and the phone page stacks providers |
| `dev/tracks.test.tsx`, `dev/composer.entry-a.test.tsx` (focus-hint describe) | Pill geometry, tasks and subagents (a row's archive action is a toolbar button: tooltip after 300 ms, its glyph a fixed `foreground-muted`; while it archives it holds a spinner and takes no second press), MCP, job controls and incremental output, Move to background (⌘B), Git gating, event refresh and visibility-aware polling, and the diff pill in a folder whose `filesystem.changed` events keep coming while its first read is in flight (a read in flight restarts only once there are totals, as TanStack's `invalidateQueries`); focus hint at wide and narrow widths, the placeholder's one short copy at every width, and the resting look (border, hint) while the window isn't key |
| `dev/attachments-entry.test.tsx` (attachments describe) | A small paste is inlined; a file over 256 KiB is uploaded (`file:` URI, the host's id); a copied local file (`file:` URL) is read on this device and inlined or uploaded like a picked file; past 4 MiB the attachment error, nothing uploaded. Fails against the previous inline-only `attachments.ts`. Paste image (`readClipboardImage`, clipboard-image.ts): an empty clipboard is never read (`hasImage` first), an image becomes `clipboard.png` with its bytes |
| `dev/attachments-entry.test.tsx` (add-to-chat describe) | Add to chat without a mounted composer: a line range goes into the saved draft and the composer that opens later adopts it; a missing file shows as the attachment error; an unknown host is refused |
| `src/features/new-session/new-session.test.tsx` | Launcher fields, Create, inline failures and retries, per-ID drafts, real fixture transcript-to-draft handoff |
| `dev/mobile.test.tsx` | Headless Android 412×915 and iPad 834×1194, 1194×834 and 375×1194 Split View. Safe areas, fields and title Next, settings Back, long-press Send, fullscreen and draft retention, track rail and sheets, paste, picker options and the cumulative attachment budget. |
| `dev/mobile.screens.test.tsx` | Run serially with `scripts/device-test.sh ios` and `scripts/device-test.sh android` followed by the file path. Uses the full fixture app and captures the launcher and session placeholder, draft, settings, attachments and pasted image in `artifacts/mobile/{ios,android}/composer-*.png`. The iPad case checks that the dock rises while the header stays in place. |

The native captures use the harness's input paste, which does not exercise the system clipboard's
**Paste image** action. The Android emulator run does not exercise the software keyboard lift.

## Limits

- **Autocomplete detail card:** there is no card beside the highlighted row; rows show a command's or
  skill's description on one line.
- **The `/` list while the commands load** shows a "Loading commands..." row.
- **Escape on a leading command** clears the input only when the command is the whole input.
- **/btw** (`side-question.tsx`) opens a temporary side panel tab per question, answered once by
  `HostStore.generate`. The tab row doesn't draw its unread mark yet (the shell's `tabUnread`; see
  `src/app/README.md`). **/side** forks the composer's session into a Side chat tab listed under the
  route's session, so a Side chat's own composer forks itself as the panel's `session.side-chat` does.
- **Editing a queued prompt** stays disabled ("OpenCode does not support editing queued messages.").
- **Model picker:** no Agents entry, no Agents pane, no Create Agent row and no Agent
  editor (see "Picker and tracks"). A configured Agent is found through search.
- **Desktop input:** NSH reports Return as a submit event. Held-Return and AppKit IME are unverified.
- **Native photo normalization:** the NSH picker has one quality per request, so an oversized JPEG is not
  re-encoded at a lower quality. Photos still above the remaining prompt budget are refused.
- **Subagents:** the track renders every row; it does not virtualize long lists.
