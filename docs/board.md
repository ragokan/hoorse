# Board

The Board shows your GitHub work beside your sessions: **My work** (your issues, pull requests and reviews, grouped by what they need), one GitHub **Project**'s Status columns, an **item page** for an issue or pull request, and **Start session** from an item. The Work card links back to it.

The contract is `packages/oc-plugin/src/board/shared.ts` (`hoorse-oc-plugin/board`, re-exported as `@hoorse/protocol/board`). The app's side is `packages/app/src/features/board/`.

## Data

Everything on the Board is read from GitHub with the host's own `gh`, through the plugin's `board.*` RPCs ([the methods](../packages/oc-plugin/README.md#board)). The app holds no token and calls GitHub never; the daemon only forwards the calls. Without `gh`, or signed out, every read answers that status instead of data.

**The plugin calls GitHub's GraphQL over HTTP with `gh`'s token** (`board/gql.ts`): `gh auth token` is read once and held in the plugin's memory only, never logged, stored or put in a message, and read again once when GitHub refuses it (a second refusal is "signed out"). Starting `gh` for each call cost about 0.25 s. `gh api graphql` still carries a call when `GH_HOST` names another host, when the token can't be read for a reason other than `gh` missing or signed out, or when GitHub can't be reached over HTTP (a proxy `gh` knows and the plugin doesn't). Tests point the calls at a fake GitHub through `OPENCODE_IMPROVED_GITHUB_GRAPHQL_URL`.

What is stored is small: the **sources** (the one project and which of your items My work shows) in plugin storage, shared by every device of the host, a session's link to an item in its Work record, and the **last reading** of the project and of My work (one each, in plugin storage under `board/kept/v1/`). Everything else is read, cached for 55 seconds per source and never stored. Two devices asking within the minute cost one GitHub call. My work and a project asked for up to a minute after that get the last reading at once, and a new read starts behind the answer (`reuse` in `board/reader.ts`): a view polling every 60 s waits on GitHub only for its first read, and shows a reading begun at most about two minutes ago. Once `gh auth status` has answered, the Board answers with it and checks again behind the answer (`knownGhStatus`), which saves 0.7 s a minute; its last "ok" is kept in plugin storage, so the first read after a restart doesn't wait on it either (any other status is checked first). A failed read keeps showing the last good one, marked stale, and is not retried for 15 seconds.

**The last reading outlives a restart.** With nothing fresh enough (a restarted plugin, or a view opened more than two minutes after its last read), the project or My work answers with the last reading it has, cached or kept, marked `stale`, while GitHub is read behind it. The app reads again 5 s after a stale answer, up to three times in a row because a cold project read takes about 5 s, so the new reading shows within seconds; a stale answer with an `error` is a failed refresh, which the plugin backs off for 15 s, so it waits for the 60 s poll. A kept reading is written to storage only when its content changed, or hourly so its age stays within the day it may be shown: an open view no longer rewrites a project's reading (about 1.3 MB at 1,000 items) every minute. A kept reading only answers its own key (the project, or My work's day and sources revision) and only for a day; a write forgets it with the cached one, so the read after a write waits for GitHub. Reading My work also reads the saved project behind it (never a suggested one), so the Project view opens with data; the cache keeps that to one read a window. Restarted on a 239-item project, the Project view answered in 0.5 s instead of 5.8 s, and opened 3 s after My work in 3 ms instead of 4.8 s, with fresh data about 4 s sooner.

**Cost.** The apps poll a minute apart, only while the Board is visible. GitHub's budget is 5,000 points an hour: My work is one query of about 19 points, a project read of 238 items about 18 (three pages of ids at 1 point, five card calls at 3), an item page 1 or 2. The Board keeps the cost down by what it leaves out, not by polling less: a card carries check _counts_, never every check run, review thread or merge state, which are what GitHub is slow to compute.

**Projects are read in two steps.** A page of a hundred full cards took 9 s, and the second page of a 238-item project came back as a 502. A page of ids and Status options takes about a second, and the cards come by id: each page's as it arrives, beside the next page, 25 to a call and eight calls at a time (a call's time grows with its cards: 10 in 1.2 s, 50 in 2.5 s, 100 in 6 s). Reading a project of 238 items fell from 23 s to 9 s, then to 5–6 s. Most of what is left is the pages of ids, one after another: GitHub's cursors encode a position, not an offset, so pages can't be asked for side by side. A project is read up to 1,000 items (`truncated` says when there were more), each column shows its newest 50, and "Show more" is served from the same cached reading.

**One project.** The sources name one project. While none is saved, the Board suggests the project the user's own open items (assigned or authored) are on most often, and the Project view reads from it until a project is saved. The suggestion is never stored.

A token without `read:project` loses only the Project view and the Status of items. My work and the item page read again without the project fields, and the Project view asks for `gh auth refresh -s read:project` on the host.

## My work

My work is the Board's default view (`/board`). The plugin groups the items (`board.mine`); the device then moves any item a session links with open Work needs to **Needs you**, keeping its reason and showing the newest need under the row (`promoteNeeds` in `features/board/mine.ts`). The Work records are already in every session's metadata, so this costs no read.

- **Reads.** The app polls; the plugin has no Board timer. My work reads once on open, on Refresh and every 60 s while the Board's page shows and the app is visible. Settings over the Board, a hidden window or the Project view stop the poll. The device keeps only the last reading, in memory: a cold launch shows a spinner until the first answer.
- **Reader host.** The device's saved reader if it's connected, else the local host, else the first connected one. Every Board read goes there.
- **List.** One virtualized `List` with a header row per group (Needs you, Waiting on others, You approved not merged, Shipped today). A shipped issue's merged pull requests sit 30 pt in under it.
- **Today rail.** From 1100 pt of main width, beside the list: tally pills and today's merged, done and failing events, derived from the same reading. Reviews submitted today aren't listed: the reading carries no review times.
- **Nav row.** The sidebar's Board row (after Machine, hideable like the others) shows the Needs you count as plain text. The sidebar draws no needs dot: in the icon strip of a short window the Board button has no badge, and its tooltip and label say "Board · 2 need you". It reads `board.mine` at most every 5 minutes, only while the app is in front, the sidebar is open and the row is visible; a hidden row isn't mounted and reads nothing. It skips a read when My work read more recently, and the promoted part follows the session catalog live.
- **Route.** `/board?view=&project=&item=`. The last route is saved without `item`, so a launch never opens on an item.
- **Older host.** A plugin or daemon without the Board shows one muted line, "Update Hoorse on this host to use the Board", where the content goes.

## Item page

One component, `BoardItemPage` (`features/board/item/page.tsx`), for both presentations of the route `/board?item=owner/repo#123`: a page beside the list on a wide window, a bottom sheet (65 % and 92 %) on a phone. The Board screen picks the presentation. Closing the sheet replaces the route with the same route without `item`, then runs a jump that was waiting (Open session, New session): the jump pushes onto the page below instead of onto the sheet's own route.

- One `board.item` read per open item, repeated every 60 s while the page shows and the host is connected. The last five items stay in memory, so reopening one paints at once and refreshes behind it. An older plugin (`board.*` unknown or not allowed by an old daemon) shows "Update Hoorse on this host"; gh states show the host's name.
- Sessions come from the Work records already on the device (`sessionsByRef`), not from the host. One linked session makes Open session the main button; several give each its own.
- Checks and the review reuse the Work card's marks and labels (`ChecksDot`, `ChecksRing`, `REVIEW_LABEL`, `MERGE_LABEL` in `features/work/link-row.tsx`). Failing checks list first; passes fold.
- GitHub cuts what it sends: a description at 64 KB (`bodyClipped`) and a thread at the newest 30 comments. The page says so and points at GitHub for the rest.
- Authors are initials, never network avatars.
- The Status picker and the item menu are slots filled by `features/board/actions/`.
- The Work card's unfolded link has "Open on the Board" (`navigate({ kind: "board", item })`); Trustme builds do not draw it.

## Project

The Project view shows one GitHub project, the host's saved one or, with none saved, the project the plugin suggests (the one your open assigned or authored items are on most often). There is no switcher: Sources changes it.

- **Read.** `board.project` answers every Status column with its Team and Mine counts and the newest 50 items of each; "Show N more" asks for one column whole (`expand`), which the plugin slices from its cached reading. The first read of a large project takes several seconds (5–6 s for 239 items), so the view keeps a spinner until it answers and keeps the last answer on screen while it reads again.
- **Polling.** As My work: once when it shows, every 60 s while it shows, again at once when it shows after longer, and on Refresh (`boardRefreshes()`). An open item on a wide window covers the list, and counts as hiding it.
- **Mine/Team** filters on the device; the counts are the server's.
- **Wide.** 280 pt columns 12 pt apart that scroll sideways in their own scroller, each a virtualized `List`. A card shows the kind, number, a "quiet" pill after 14 days, comments, other people's initials (never yours: Mine/Team says which cards are yours), the title on up to three lines, three labels, the linked pull request's checks and review (an open closing PR first, else the newest), and the session chip from `sessionsByRef`. A Done card names only the closing PRs that merged. A session row's folder tile, here and on the item page, shows only while the Board's linked sessions span two or more folders.
- **Header.** The Board header names the project as "<title> · <owner>" (on the phone "<title> · Team" or "Mine") from the Project view's last answer, and the owner alone before it. The title "Board" never shrinks; the subtitle is cut first.
- **States.** A token without `read:project` says which `gh auth refresh` adds it, and My work keeps working. No saved or suggested project shows "Choose a project…", which opens Sources.

## Start session

Start session creates the session before it sends anything, so its Work card already links the item and its composer already holds the prompt when it opens. The order is fixed (`features/board/actions/start.ts`): create, link, fill the composer, open. A failed link keeps the session and says why in a toast (an older plugin has no `board.link`); a failed create changes nothing. The session takes New session's last Agent and model for the host, and Full access, as New session starts. The prompt is the composer's own `#N (url)` reference plus one instruction, and is never sent for the user.

**Which folder.** The app asks the reader host which GitHub repositories its folders hold (`board.folders`): the visible project folders and the folders of the 20 newest sessions, at most 64. A worktree's folder is left out, because its project's folder stands for it, and so is the root folder, which only the "global" project has. The answer is believed for 5 minutes per host however many menus ask. The candidates for a repository are the folders whose list holds it, so a wrapper such as `~/work` is a candidate next to its nested checkout. The first is the folder the user last picked for this host and repository (`startFolders`), if it is still a candidate; then the one with the newest non-archived session; then the shortest path.

**Menu.** The first row starts in that folder. "Start session in…" lists the candidates, then every project of each connected host whose plugin answers the Board; with no candidate it is the only start row. Only a pick there is remembered: the first row never pins its own choice. The menu closes on a choice and a toast says "Starting a session in <folder>…" until the session opens or fails: a menu kept open for the wait has nothing that closes it when the wait ends. NSH gives a menu opened by pointer no focused row, so ⏎, the key the first row shows, needs Down first; a menu opened from the keyboard focuses the first row.

**Writes.** Status, Assign to me and Watch ask GitHub through the plugin (`board.status.set`, `board.assign`, `board.subscribe`). Each has a gate that needs no request: no write access, no Status field, already assigned. A control the gate stops stays, disabled, with its reason in the row, tooltip and accessibility hint, so the user learns why. A refusal says what to do: `scope` names `gh auth refresh -s project` on the host, `forbidden` names the project or repository. The Status picker shows the pick at once, puts the old value back on a refusal and leaves an Alert until it is dismissed. Assign and Watch change the menu's own copy of the item, so the row reads Already assigned or Unwatch the next time it opens.

## Sources

The Sources sheet (`features/board/sources/`) chooses what the Board reads. Sources are stored on the host (`board/sources/v1`; `board.sources.get` and `board.sources.set` with `rev`), so every device sees the same Board for a host; the reader host is a device preference (`@hoorse:board`, `readerHostId`).

- **Project.** One GitHub project, `owner/projects/N`, or none. With none saved, `board.sources.get`'s `suggested` (the project the viewer's open assigned or authored items sit on most) shows marked Suggested; Save saves it as the project. Change takes `owner/projects/N` or a GitHub project URL and checks it with one `board.project` call ("Not found or no access"); Clear removes the saved project on Save. Extra repositories are not in v1.
- **Your items.** Issues assigned to you, Your pull requests and Review requests, all on by default with no setup, with counts from the last `board.mine` answer. `mine.assigned=false` drops the `assigned` and `done` searches, `authored=false` the `authored` and `merged` searches, and `reviews=false` the `requested` and `reviewed` searches.
- **Read with.** The connected hosts, chosen per device; the default is the local host if connected, else the first connected host. Each row shows the host's gh login from its last `board.mine` read. v1 has no gh account picker: the account is whatever `gh` has active on that host, so the hint says "Change the account with gh auth switch on <host>". Picking a host persists at once and re-reads that host's sources.
- **Save.** `board.sources.set` sends the draft and the `rev` the sheet was shown. `stale_rev` re-reads and keeps the draft so it can be saved again, with "Changed on another device. Review and save again". An outdated host shows "Update Hoorse on this host to use the Board" and disables Save.

## Phone

Below 600 pt the header has the drawer button, "Board" over the view's name and the Sources button; the view switch sits under it at touch size. My work is the same list with two-line titles and no trailing figures, and no rail. An open item is a sheet over the list: closing it, or Android Back, returns to the list route. The Project view shows one column at a time under status chips with their counts; the chip row scrolls sideways, the board doesn't.

All Board routes share one page, so opening and closing an item (a route change) keeps the list mounted and scrolled where it was, on the phone and on a wide window.
