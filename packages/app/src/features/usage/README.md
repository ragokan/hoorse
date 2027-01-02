# Usage

The feature has two surfaces: the Usage modal, opened over the current screen by the `usage.open` action, and the sidebar's Usage pin (`<UsageSidebarItem />`, mounted by `sidebar/components/Footer.tsx`). The pin is one line with no box, 36 pt tall on every platform (44 pt press area on touch through 4 pt vertical slop): each source is an equal column with its 12 pt mark at the left and its percentage at the right (`xs`), over a 3 pt bar. The columns start and end on the footer icons' outer glyphs. A single source also shows the pinned window's name. A source with nothing used, or an OpenDesign quota with no reading (`–%`), has a muted figure. In a sidebar too narrow for every column the gap closes up and the percent signs go; the accessibility label keeps them. Both surfaces show a host's Claude pool, OpenCode Go usage, OpenDesign quota and OpenKodo quota, in that order; Claude's mark is Claude's orange (`status-warning`, as the composer's model picker draws it), the others muted.

The Claude pool is `claudePool(host)` from `src/core/ext`. OpenDesign, OpenCode Go and OpenKodo are `openDesignUsage(host)`, `openCodeUsage(host)` and `openKodoUsage(host)` in `core/ext/usage/`.

`registerUsageFeature()` registers the `usage.open` action (the sidebar footer's Usage button runs it) and the `UsageModal` overlay, and returns a remover. It registers no Command Center entry: the palette's "open usage" surface action already runs `usage.open` (`palette/sources.tsx`).

## Data demand

- The modal retains `claudePool` only while the app is seen (`retainWhileAppDataActive`). A released pool reads as disconnected until the app comes back.
- OpenCode, OpenDesign and OpenKodo read while shown (`retainWhileAppDataActive`, with `when: usageModalOpen` in the modal, so reopening Usage reads again; all three also read on strip mount). The modal's Refresh all reads them again.
- The sidebar line stays mounted while the sidebar is collapsed or the phone's drawer is closed, so it reads through `useRetainedRead`: while the app is seen and the sidebar shows. Hidden, a source nothing has read reads once and holds until its first answer (even a failure), then reads nothing (no pool events, no down-proxy retries) and keeps its last reading. Showing the sidebar reads once more.
- The minute clock runs while a view holds it and the app is visible. Relative times catch up immediately on return, then update on wall-clock minute boundaries.

## Pins

Pressing a window row pins it for the strip. Claude, OpenCode and OpenDesign share one pin list, `pins: [{ sourceId, windowId }]` in the device settings' `usage`. A pin saved for the removed Azure source no longer matches the pin schema, so it is dropped when the preferences load (no error, no empty slot in the strip); it stays in storage until the next preference change writes the list without it. **Settings → Percentages** switches quota percentages between used and remaining.

## Host order and the host filter

Both surfaces use the host saved in the device's `usage.serverId` if it is still registered; otherwise they use the oldest registered host. The modal's `HostFilter` appears for two or more hosts, lists them oldest first, and has no "All hosts" option. Opening it retries offline hosts (`retryOnOpen`).

## The cc-proxy plugin read and error states

The Claude pool reads cc-proxy through OpenCode's plugin (`ccproxy.quota.get`, `ccproxy.accounts.check`, `rpc.opencode-improved.ccproxy.event`) via `claudePool(host)` in `src/core/ext/usage/store.ts`.

- **Reads**: the daemon answers `ccproxy.quota.get` from its [usage cache](#the-daemons-usage-cache), so a pool event makes the app read again but OpenCode is asked at most every 5 minutes; the figures and "Updated … ago" follow the stored reading.
- **Usage modal**: `showsClaudePool` is true for any error except `not_configured`, so a host without cc-proxy configured hides the Claude card, while other errors show "<message> on this host" in its notice card.
- **Sidebar line**: it has no Claude source when the pool was never read.
- **Troubleshooting**: run `cc-proxy doctor` on the affected host, where cc-proxy runs inside OpenCode. For `unavailable` or `timeout`, retry afterward; for other reported errors, also check the installed cc-proxy version.

## Hidden and last-known reads

OpenCode and OpenDesign share these rules.

- A host without the source reads as `hidden` and shows nothing: no card, no strip entry, no error.
  - OpenDesign: no account (`quota: null`), or every read failed so far (the quota is null until one succeeded).
  - OpenCode: `data: null` (not signed in to an OpenCode Console workspace) or no `go`.
- A failed read keeps the last reading; with no earlier reading nothing shows. For OpenDesign, a refused `opendesign.usage.get` takes the same failed-read path.
- After a failed read the OpenCode and OpenDesign cards stay with "Showing last known quota" (OpenDesign also when the daemon marks the reading `stale`); the strip keeps its figure with no extra mark.

## OpenDesign quota

The host's OpenDesign coding-plan quota shows in the Usage modal and the strip (`opendesign.tsx`, over `core/ext/usage/opendesign.ts`).

- **oc-plugin reads it**: the app calls `opendesign.usage.get` through the tunnel, answered from the daemon's usage cache. It gets quota data, never the control key; it does not read `~/.amr/config.json` or call amr-api.
- **Account API** (`packages/oc-plugin/src/usage-sidebar/opendesign.ts`): the reader uses the control key as a Bearer token to look up `/api/v1/workspaces/current`, then reads the workspace's `billing/preflight` (`funding-check` returns the same `codingPlan`). A missing or invalid key gets 401. It sends a `User-Agent`, though the documented GETs succeeded without it, contrary to OpenDesign issue #8674.
- **Credits, never dollars**: the API has no dollar rate; the estimate in OpenDesign issue #9727 isn't an API conversion.
- **Windows**: pins use sourceId `opendesign` and windowId `5h` or `7d` by duration; the strip defaults to the weekly (7d) window when no pin is stored. OpenDesign and OpenCode rows show a reset countdown and the exact local reset time. OpenDesign also lists used, remaining, and limit credits.
- **Mark**: if the `opendesign` icon isn't registered, only the mark is omitted; quota and pins still work.
- **Cache**: the daemon's [usage cache](#the-daemons-usage-cache) answers while the stored quota is under 5 minutes old. A card's Refresh and Refresh all send `refresh: true`, which accepts a stored quota under a minute old; the strip and the modal reading on mount are plain reads.

## OpenCode Go usage

`OpenCodeSection` (`opencode.tsx`, over `core/ext/usage/opencode.ts`) shows in the Usage modal between Claude and OpenDesign.

- **The read**: `GET /api/experimental/usage/limits` with `location[directory]` = the host's control folder (`host.controlFolder()`), over the existing OpenCode route tunnel; the daemon answers it from its [usage cache](#the-daemons-usage-cache). A daemon whose route table refuses the route, or answers 404, fails the read. While the control folder is `null` nothing is read; the source reads once it is known. A `location_not_ready` or any other failed read keeps the last reading, and so does a malformed body.
- **Windows**: `5h` = `rolling` and `7d` = `weekly` (the strip's default when no pin is stored); `monthly` stays out. Rows pin with `pinUsageWindow`, sourceId `"opencode"`, windowId `"5h"` | `"7d"`. Both meters are required: a missing meter is a failed read, not a `–%` figure.
- **Percentages**: `limited` means 100% used; otherwise the reported percentage is clamped to 0–100. Remaining is `100 - used`. Color always follows usage, from the same rounded percent used that sets the figure's severity: gray (modal meter `foreground-muted`, strip bar `foreground-secondary`, figure `foreground`) under 60%, `status-warning` from 60% through 85%, the bolder `status-warning-strong` over 85% and under 100%, and `status-danger` / `status-danger-text` at 100% or more. `usageTone` in `core/ext/usage/averages.ts` is the one rule; bars, row figures, averages and the sidebar strip all use it, in every theme (`status-warning-strong-text` is the bolder orange lifted to keep the warning's contrast on the surfaces text sits on).

## OpenKodo quota

OpenKodo is OpenCode Go's source and card (`OPENKODO` in `opencode.tsx`, `openKodoUsage` in `core/ext/usage/opencode.ts`) with its own mark, name, pins (sourceId `"openkodo"`) and test IDs, after OpenDesign.

- **The plugin reads it**: the app calls oc-plugin's `openkodo.usage.get` over the OpenCode call tunnel. The plugin sends the key in `~/.config/opencode-improved/openkodo-key` to `api.openkodo.ai/api/plugin/usage` alone, keeps the reading for a minute (the TUI's Usage line shares it) and through a failed read, and answers the 5-hour and weekly windows as Go meters, or `quota: null` without a key or before a first reading. The app never sees the key.
- **Failures hide it**: a null quota or a refused read shows nothing and never raises the modal's "Unable to load usage": a 0.1.4 plugin or daemon refuses the method.

## The daemon's usage cache

OpenDesign's quota, OpenCode Go's limits and the Claude pool's quota are stored in `usage-cache.sqlite` in the daemon's own home (`packages/server/src/utils/usage-cache.ts`), so every device and every daemon restart shares the last upstream answer. The stable and beta daemons have separate homes, so separate files. The file is a cache: deleting it only costs one upstream read, and a file that is not a database is ignored for that run (the readings stay in memory).

- **Reads**: a stored reading under 5 minutes old answers; otherwise the daemon calls the upstream, stores the answer and serves it. Devices that ask during a call share it.
- **Refresh**: a request with `refresh: true` accepts a stored reading under a minute old, and calls the upstream only past that.
- **Failure**: a failed call serves the last stored reading (OpenDesign marks it `stale`), and with none stored the OpenDesign card hides.
- **OpenCode Go's 503**: a host with no OpenCode Console answers the limits 503 each time, which is normal there. The daemon asks again after 10 minutes (a minute for a card's Refresh), answers the 503 as it came in between, logs one info line when that changes, and writes no warning or problem entry for it. The card shows nothing while no reading has succeeded.
- **Through the tunnel**: OpenCode Go's `GET /api/experimental/usage/limits`, the Claude pool's `ccproxy.quota.get` and `opendesign.usage.get` keep these rules inside the daemon's OpenCode bridge (`OpenCodeBridge.call`), so they stay ordinary tunnel calls and every client's read, a restart included, is served from the file. A call carries `refresh: true` for a card's Refresh. A successful `ccproxy.accounts.check` drops the stored pool quota, so the read after a Check asks OpenCode. Only a 200 answer is stored; any other answer reaches the app as it came, and a read that fails after a good one serves the stored answer. A client without `daemon.read` is refused as before.

## Card Refresh

OpenDesign's card sends `refresh: true` (`OpenDesignSource.refresh(true)`): the daemon reads the upstream only when its stored reading is over a minute old, so repeated presses never reach it. OpenCode's card sends it too (`OpenCodeSource.refresh(true)`). Claude's per-account refresh is an account check, which always runs and requires `daemon.manage`; the quota read after it asks OpenCode.

The card button spins during a read, including Refresh all, without replacing the last figure or starting a second read on another press. A failed, dropped, or timed-out read shows an error on that card only (`usage-<source>-refresh-error`), not a modal-level error. The next successful read clears it, even if it runs automatically. Offline hosts disable Refresh and explain why in the tooltip where hover is available.

## iPad and Android

- **Dialog** (`modal.tsx`): src/ui `Dialog` presents a bottom sheet below 600 pt. Its header sets `actionsYieldToTitle`, so the host filter's label gives way and "Usage" stays readable.
- **Settings** (`controls.tsx`): a 340 pt popover on wide layouts and a content-sized Settings sheet on compact layouts. With the popover open, Escape closes it first; the next Escape closes the dialog.
- **Touch size**: toolbar and card `IconButton`s take `compact={isCompact()}` and have a 44 pt touch frame on iOS and Android. `HostFilter` also takes `compact={isCompact()}`. The Claude pool Check button uses `size={isCompact() ? "md" : "sm"}` (44 pt on compact, 32 pt on wide).
- **Freshness** (`claude.tsx`): hover tooltips are desktop-only (`isDesktop`). Freshness appears inline whenever `isNative || isCompact()`, and on stale or non-refreshable cards.

## Dev checks

To exercise reconnect-on-open, use the `reconnects` hosts scenario in `dev/Entry.tsx`; Build box otherwise stays offline on retry.
