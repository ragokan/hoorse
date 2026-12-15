# Usage

The feature has two surfaces: the Usage modal, opened over the current screen by the `usage.open` action, and the sidebar's Usage pin (`<UsageSidebarItem />`, mounted by `sidebar/components/Footer.tsx`): one line at a constant height (32 pt on every platform; 44 pt press area on touch through 6 pt vertical slop, with 6 pt between it and the footer icons): with a single source, its 12 pt mark, the pinned window's name, a 3.5 pt bar resting on the line's bottom and the percentage (`xs`, the same as the window name; a source with no percentage, Azure's cost, shows the amount alone); with two or more, the pre-Ink line --- each source's mark and figure side by side, 12 pt apart, truncating rather than wrapping, with no window names or bars --- inside the same ringed card. Both show a host's Claude pool, OpenCode Go usage, OpenDesign quota and Azure costs, in that order; Claude's mark is Claude's orange (`status-warning`, as the composer's model picker draws it), the others muted.

The Claude pool is `claudePool(host)` from `src/core/ext`. OpenDesign and OpenCode Go are `openDesignUsage(host)` and `openCodeUsage(host)` in `core/ext/usage/`.

`registerUsageFeature()` registers the `usage.open` action (the sidebar footer's Usage button runs it) and the `UsageModal` overlay, and returns a remover. It registers no Command Center entry: the palette's "open usage" surface action already runs `usage.open` (`palette/sources.tsx`).

## Data demand

- The modal retains `claudePool` only while the app is seen (`retainWhileAppDataActive`). A released pool reads as disconnected until the app comes back.
- OpenCode and OpenDesign read while shown (`retainWhileAppDataActive`, with `when: usageModalOpen` in the modal, so reopening Usage reads again; OpenCode also reads on strip mount). The modal's Refresh all reads them again.
- The sidebar line stays mounted while the sidebar is collapsed or the phone's drawer is closed, so it reads through `useRetainedRead`: while the app is seen and the sidebar shows. Hidden, a source nothing has read reads once and holds until its first answer (even a failure), then reads nothing (no pool events, no down-proxy retries) and keeps its last reading. Showing the sidebar reads once more.
- The minute clock runs while a view holds it and the app is visible. Relative times catch up immediately on return, then update on wall-clock minute boundaries.

## Pins

Pressing a window row pins it for the strip. Claude, OpenCode, OpenDesign and Azure share one pin list, `pins: [{ sourceId, windowId }]` in the device settings' `usage`. At most one Azure window can be pinned per device. **Settings → Percentages** switches quota percentages between used and remaining.

## Host order and the host filter

Both surfaces use the host saved in the device's `usage.serverId` if it is still registered; otherwise they use the oldest registered host. The modal's `HostFilter` appears for two or more hosts, lists them oldest first, and has no "All hosts" option. Opening it retries offline hosts (`retryOnOpen`).

## The cc-proxy plugin read and error states

The Claude pool reads cc-proxy through OpenCode's plugin (`ccproxy.quota.get`, `ccproxy.accounts.check`, `rpc.opencode-improved.ccproxy.event`) via `claudePool(host)` in `src/core/ext/usage/store.ts`.

- **Reads**: the daemon answers `ccproxy.quota.get` from its [usage cache](#the-daemons-usage-cache), so a pool event makes the app read again but OpenCode is asked at most every 5 minutes; the figures and "Updated … ago" follow the stored reading.
- **Usage modal**: `showsClaudePool` is true for any error except `not_configured`, so a host without cc-proxy configured hides the Claude card, while other errors show "<message> on this host" in its notice card.
- **Sidebar line**: it has no Claude source when the pool was never read.
- **Troubleshooting**: run `cc-proxy doctor` on the affected host, where cc-proxy runs inside OpenCode. For `unavailable` or `timeout`, retry afterward; for other reported errors, also check the installed cc-proxy version.

## Hidden and last-known reads

OpenCode, OpenDesign and Azure share these rules.

- A host without the source reads as `hidden` and shows nothing: no card, no strip entry, no error.
  - OpenDesign: no account (`quota: null`), or every read failed so far (the daemon answers null until one succeeded).
  - OpenCode: `data: null` (not signed in to an OpenCode Console workspace) or no `go`.
  - Azure: the daemon answers null when it has no configured Azure usage proxy to read.
- A failed read keeps the last reading; with no earlier reading nothing shows. For OpenDesign and Azure, a request the daemon refuses throws at the daemon boundary and takes the same failed-read path.
- After a failed read the OpenCode and OpenDesign cards stay with "Showing last known quota" (OpenDesign also when the daemon marks the reading `stale`); the strip keeps its figure with no extra mark.

## OpenDesign quota

The host's OpenDesign coding-plan quota shows in the Usage modal and the strip (`opendesign.tsx`, over `core/ext/usage/opendesign.ts`).

- **The daemon reads it**: `DaemonClient.getOpenDesignUsage()` sends `usage.opendesign.get.request`. The app gets quota data, never the control key; it does not read `~/.amr/config.json` or call amr-api.
- **Account API** (`packages/server/src/opendesign/`): the daemon uses the control key as a Bearer token to look up `/api/v1/workspaces/current`, then reads the workspace's `billing/preflight` (`funding-check` returns the same `codingPlan`). A missing or invalid key gets 401. The daemon sends a `User-Agent`, though the documented GETs succeeded without it, contrary to OpenDesign issue #8674.
- **Credits, never dollars**: the API has no dollar rate; the estimate in OpenDesign issue #9727 isn't an API conversion.
- **Windows**: pins use sourceId `opendesign` and windowId `5h` or `7d` by duration; the strip defaults to the weekly (7d) window when no pin is stored. OpenDesign and OpenCode rows show a reset countdown and the exact local reset time. OpenDesign also lists used, remaining, and limit credits.
- **Mark**: if the `opendesign` icon isn't registered, only the mark is omitted; quota and pins still work.
- **Cache**: the daemon's [usage cache](#the-daemons-usage-cache) answers while the stored quota is under 5 minutes old. A card's Refresh and Refresh all send `refresh: true`, which accepts a stored quota under a minute old; the strip and the modal reading on mount are plain reads.

## OpenCode Go usage

`OpenCodeSection` (`opencode.tsx`, over `core/ext/usage/opencode.ts`) shows in the Usage modal between Claude and OpenDesign.

- **The read**: `GET /api/experimental/usage/limits` with `location[directory]` = the host's control folder (`host.controlFolder()`), over the existing OpenCode route tunnel; the daemon answers it from its [usage cache](#the-daemons-usage-cache). A daemon whose route table refuses the route, or answers 404, fails the read. While the control folder is `null` nothing is read; the source reads once it is known. A `location_not_ready` or any other failed read keeps the last reading, and so does a malformed body.
- **Windows**: `5h` = `rolling` and `7d` = `weekly` (the strip's default when no pin is stored); `monthly` stays out. Rows pin with `pinUsageWindow`, sourceId `"opencode"`, windowId `"5h"` | `"7d"`. Both meters are required: a missing meter is a failed read, not a `–%` figure.
- **Percentages**: `limited` means 100% used; otherwise the reported percentage is clamped to 0–100. Remaining is `100 - used`. Color always follows usage, from the same rounded percent used that sets the figure's severity: gray (modal meter `foreground-muted`, strip bar `foreground-secondary`, figure `foreground`) under 60%, `status-warning` from 60% through 85%, the bolder `status-warning-strong` over 85% and under 100%, and `status-danger` / `status-danger-text` at 100% or more. `usageTone` in `core/ext/usage/averages.ts` is the one rule; bars, row figures, averages and the sidebar strip all use it, in every theme (`status-warning-strong-text` is the bolder orange lifted to keep the warning's contrast on the surfaces text sits on).

## Azure costs

- **The daemon reads it**: the app sends `azure.costs.get.request`, never a direct proxy request. The daemon discovers `azure-usage-proxy` origins from Azure-family provider base URLs, sums distinct proxies, and counts origins reporting the same host and database only once.
- **Proxy checks**: `GET /stats.json?window=24h|7d|30d` returns estimates based on the proxy's pricing file and usage database, not Azure bills. `GET /healthz` reports whether the database is open (`db_open`). The documented Tailscale listener relies on network access rather than HTTP authentication.
- **Where**: one card in the Usage modal, last (`modal.tsx` `HostUsageBody`), and the strip's last source (`sidebar-item.tsx`), which opens Usage.
- **Window**: the strip shows the pinned window (`24h`, `7d` or `30d`; the card's rows are radios), else 7 days when no pin is stored. The strip rounds to whole dollars from $10 (so $20.50 shows as $21); the card keeps cents, or four decimal places below one cent.
- **Reads**: one source per host connection and window (`azureCostsSource`), kept while a view shows it (`useRetainedRead`: the app seen and the panel shown; a hidden panel keeps its last figure). Every 30 minutes (`AZURE_COSTS_REFRESH_MS`) the sources re-read; the daemon's usage cache decides whether that reaches the proxy. The modal's Refresh all re-reads with `refresh: true`.
- **Failure**: the card needs a report for at least one window; the strip needs one for its selected window. A failed read keeps the last report. Nothing is logged per poll.

## The daemon's usage cache

OpenDesign's quota, each Azure window's report, OpenCode Go's limits and the Claude pool's quota are stored in `usage-cache.sqlite` in the daemon's own home (`packages/server/src/utils/usage-cache.ts`), so every device and every daemon restart shares the last upstream answer. The stable and beta daemons have separate homes, so separate files. The file is a cache: deleting it only costs one upstream read, and a file that is not a database is ignored for that run (the readings stay in memory).

- **Reads**: a stored reading under 5 minutes old answers; otherwise the daemon calls the upstream, stores the answer and serves it. Devices that ask during a call share it.
- **Refresh**: a request with `refresh: true` accepts a stored reading under a minute old, and calls the upstream only past that.
- **Failure**: a failed call serves the last stored reading (OpenDesign marks it `stale`), and with none stored the OpenDesign card hides and the Azure card shows nothing. Azure's own per-proxy failure hold still applies, and a report that holds a figure kept from an earlier read is shown but not stored as fresh.
- **Through the tunnel**: OpenCode Go's `GET /api/experimental/usage/limits` and the Claude pool's `ccproxy.quota.get` keep these rules inside the daemon's OpenCode bridge (`OpenCodeBridge.call`), so they stay ordinary tunnel calls and every client's read, a restart included, is served from the file. A call carries `refresh: true` for a card's Refresh. A successful `ccproxy.accounts.check` drops the stored pool quota, so the read after a Check asks OpenCode. Only a 200 answer is stored; any other answer reaches the app as it came, and a read that fails after a good one serves the stored answer. A client without `daemon.read` is refused as before.

## Card Refresh

Azure's card refreshes all three windows with `refresh: true`, and OpenDesign's card sends it too (`OpenDesignSource.refresh(true)`): the daemon reads the upstream only when its stored reading is over a minute old, so repeated presses never reach it. OpenCode's card sends it too (`OpenCodeSource.refresh(true)`). Claude's per-account refresh is an account check, which always runs and requires `daemon.manage`; the quota read after it asks OpenCode.

The card button spins during a read, including Refresh all, without replacing the last figure or starting a second read on another press. A failed, dropped, or timed-out read shows an error on that card only (`usage-<source>-refresh-error`), not a modal-level error. The next successful read clears it, even if it runs automatically. Offline hosts disable Refresh and explain why in the tooltip where hover is available.

## iPad and Android

- **Dialog** (`modal.tsx`): src/ui `Dialog` presents a bottom sheet below 600 pt. Its header sets `actionsYieldToTitle`, so the host filter's label gives way and "Usage" stays readable.
- **Settings** (`controls.tsx`): a 340 pt popover on wide layouts and a content-sized Settings sheet on compact layouts. With the popover open, Escape closes it first; the next Escape closes the dialog.
- **Touch size**: toolbar and card `IconButton`s take `compact={isCompact()}` and have a 44 pt touch frame on iOS and Android. `HostFilter` also takes `compact={isCompact()}`. The Claude pool Check button uses `size={isCompact() ? "md" : "sm"}` (44 pt on compact, 32 pt on wide).
- **Freshness** (`claude.tsx`): hover tooltips are desktop-only (`isDesktop`). Freshness appears inline whenever `isNative || isCompact()`, and on stale or non-refreshable cards.

## Dev checks

To exercise reconnect-on-open, use the `reconnects` hosts scenario in `dev/Entry.tsx`; Build box otherwise stays offline on retry.
