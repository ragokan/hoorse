# Agent stream performance

The daemon batches native OpenCode events without rewriting them. Batching controls delivery cadence, not burst size. Never delay store updates or lifecycle events to smooth paint. [Timeline synchronization](timeline-sync.md) owns recovery and [native identity](timeline-sync.md#native-identity).

## Invariants

- Keep full source in the store. If pacing display, measure and select only the visible slice, cut at grapheme boundaries, and bound repaint rate independently of refresh rate. Show first sight whole, flush on completion, and don't replay finished text on hydration or remount.
- Keep the current reply mounted across completion. Queued prompts and empty assistant headers must not displace a changing reply into history. Reuse unchanged rows and arrays from immutable snapshots; never mutate shared snapshot data.
- A page that doesn't show (a session screen kept hidden on the Mac and iPad, one under Settings: `usePageShown`) keeps the stream it shows while its timeline runs on, and catches up as it shows. Anything else on the screen that reads per-delta state (`timeline.messages()`, `inbox()`, the session's info) re-runs on every streamed part, shown or not: narrow it to the value it renders (a boolean `computed`, an `equals`) so a part commits nothing outside the transcript. The session's info also changes with a rename, a status change and every step end, and a plain function over it (`writable`, `actionsWritable`) made each footer on screen build its copy, fork and stats buttons again: a rename cost 485 mount items in a chat of 80 turns, 5 as a `computed`. The same goes for `cwd`, which every tool-call row reads: it follows the session's record, one entry of the host's catalog, so an event of any other session rebuilt the rows on screen (a rename elsewhere cost 462 mount items and 338 layouts, now none).
- A row's own conditions (`cond ? A : B`, `discloses()`, `hidden()`) run again for every value they read, and a condition that reads text still streaming builds its branch again each time, although its answer did not change: a thinking row, its glyphs and its shimmer were built again by every frame of a reasoning part's paced reveal and by every text delta below it (about 400 mount items and 440 ops a word). Make such a condition a `computed`: the branch stays while its answer does. The edit row's labels and open-file control (`ExpandableBadge`) and a prompt's bubble (`UserMessage`) were the same at each turn boundary. A computed reads its inputs when they change, before a handed-over cell's old row goes, so what it reads must tolerate an item that is not the row's kind (`ThoughtRow`'s and `UserMessage`'s text). A value a parent reads inside a child's condition behaves the same: the turn footer's stats button takes its press slop as a getter, because the slop moves when the fork menu beside it comes and goes around a send, and read in the footer's ternary it built the button again. A turn's end builds its footer and the rewind control of each prompt on screen (about 400 mount items), the next turn's start moves the last footer from the stream's tail into its row (about 900 with the outline rail's new tick); what is already on screen stays. `nsh test --trace` prints each mount batch under its step, which is how to find a row built again; `stream-cost.test.tsx` holds the budgets.
- NSH runs an element's bound props as one effect: when one changes, it reads them all again. A reply's `TextView` changes its text on every reveal frame, so its classes, styles and options are `computed`; as plain calls they were worked out 60 times a second, a third of the frame's JS. A `computed` runs as soon as what it reads changes, read by anyone or not: don't export one nothing on screen uses, and end one whose readers are closed (the command palette lists nothing until it opens).
- What stands outside the `List` has no window. A view and a computed per message there (the outline rail's ticks) was most of the cost of opening a long chat, and moving the current one woke them all: past 100 prompts the rail draws its ticks in one canvas. The same goes for a second copy of a growing text: a hidden copy of the phone composer's draft was laid out with every key.
- Group and collapse before windowing. Regrouping, expansion and width changes can change presentation without changing the source. Compare new layout fields in `shareLayoutItem` in `packages/app/src/features/timeline/logic/layout.ts` and render from the current layout item. Compare values, not objects, for anything a stage rebuilds without changing it: a prompt that starts a turn walks the tail's timing again and makes a new `TurnTiming` for every turn, which gave every footer a new layout row until the footer compared its completion time.

## On-demand details

Count empty reasoning parts in work totals, but hide empty disclosures and groups with no readable thoughts. Render reasoning as compact Markdown only when open, without resolving file paths. Keep `Thinking` while running; a completed row can use `Thought: …` for a first-line bold or `#` heading, capped at 60 characters. Never animate a brain in reasoning rows, group summaries or the working indicator ([states](design.md#states)). Keep the [working indicator and tool shimmer](running-indicators.md) independent of text updates.

OpenCode withholds running command output from the part until completion. Given a `shellID`, read `shell.output` by byte cursor only in an open row or sheet. Budget roughly one read per second and at most the newest 64 KiB; keep interim output local to details and use the part's result at completion. See `packages/app/src/features/timeline/logic/live-shell-output.ts`.

## Turn statistics

Use loaded messages only; opening stats must not fetch history, usage or session stats. Group by `startsExecution`: a prompt or waking synthetic message, not a passive fork notice. First-token wait starts at step dispatch; throughput ends at `time.streamed`, before tools settle. If `time.firstToken` is missing or invalid, label dispatch-to-body timing as a fallback in the card and session average; don't substitute reasoning timestamps. Average only completed loaded turns and update only the changed turn's contribution.

Show the upstream “Worked for …” label on one line, only once the turn's input and idle are loaded. Subscribe the footer to its own duration, not the whole stats snapshot.

## Markdown cost

Use the shared [renderer](markdown-renderer.md). Display budgets are separate from [transport limits](timeline-sync.md#older-history). If rendering incrementally, reuse settled work and leave the unfinished line and open block in context; one long open block can still dominate cost: NSH lays out and draws a streamed code block whole with every update, so what the app adds per frame must not grow with the block too (`engine-source.ts` prepares an open fence's new text only, and the whole tail when it holds hidden characters). Check a possible trailing fence closer in its quote or list container, respecting code indentation. Hold an ambiguous closer until it closes, proves to be code or the reply ends, without rescanning settled text.

Reference definitions can reinterpret earlier text, and HTML and tables can make block boundaries unsafe. Keep view and image identity stable; don't move a split while selection intersects the reply. Render completion as one document for [cross-paragraph selection](markdown-renderer.md#native-selection).

## A page of older history

A page that lands changes the start of every list between the store and the screen and nothing else, so each stage works
on the page and keeps the rest. The contract is `packages/app/src/core/model/prepend.ts`: `frontChange(previous, next)` says
which first rows of `next` stand where which first rows of `previous` stood (the page, and the few rows after it whose turn
the page changes), and a stage that builds such a list says so with `madeInFront`, so the next stage does not compare them.
The message projection, the rows (`createChatStream`), the grouping and its host index, turn timing and layout each have a
path for it and fall back to the whole list when they cannot: a page that leaves a task list, a usage-limit warning or a
failure open for the rows after it (the rows), a run or turn that no boundary closes before the list ends (the others).
Only the page, and the rows up to the first boundary the old and new lists share, are projected, grouped, timed and laid
out again.

A stage that walks the whole history per page costs the loaded depth in JS on every landing (11 ms at 2000 messages on the
Mac, against 1.7 at 200). A footer host keeps the reply's own rows, not their place in the list, so a page does not make
every footer a new object. `older-page-churn.test.ts` holds the contract: every stage's result equals a fresh pass over the
same messages, for the fixture shapes and for random chats cut anywhere, and the rows each stage walks per page stay within
twice as many at 2000 loaded messages as at 200.

## Measuring

Count actual parser calls and input size, not renderer calls. Use deterministic counts for regressions; synthetic arrivals don't establish runtime smoothness. For [opt-in measurements](testing.md#opt-in-measurements), capture real arrivals, visible progress and frame stalls together, and retain build mode, viewport and samples. Follow [testing](testing.md) and [QA](qa.md).
