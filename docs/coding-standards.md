# Coding Standards

Use the smallest change that gives the behavior one clear owner. Follow the package boundaries in
[architecture](architecture.md) and the names in [the glossary](glossary.md).

For testing rules, see [testing.md](testing.md).

## Core principles

- **Zero complexity budget** — every abstraction must justify itself with a specific, current benefit.
- **YAGNI** — build features and abstractions only when needed. A function called once is indirection, not abstraction.
- **No "while I'm at it" cleanups** — make the change you came for. Drive-by edits hide in the diff.
- **Functional and declarative** over object-oriented.
- **`function` declarations** over arrow function assignments.
- **`interface`** over `type` when both work.
- Avoid pass-through `index.ts` barrels. Use intentional public entry points such as `src/app` and `src/ui`; otherwise import from the source.

## Shell scripts

- Bash scripts always use `#!/usr/bin/env bash`. Never hard-code `/bin/bash`: on macOS that is Bash 3.2, while `env` finds the Bash on PATH.

## Comments and noise

- Delete any comment where removing it loses zero information. Comments explain _why_, not _what_.
- No tutorial comments (`// Use destructuring to...`), decorative section dividers (`// ===== Helpers =====`; organize with files and modules), hedging comments (`// might need to revisit`; if you're unsure, investigate) or commented-out code (git remembers).
- No `console.log` / `debugger` left behind. No `TODO: implement` stubs — if it needs to exist, write it.

## Confidence: commit to a shape

- Validate at boundaries (network, IPC, user input, file I/O), trust types internally. After the parse, the value is what its type says.
- Every `?.` and `??` past the validation boundary is unconfident code — either the boundary should resolve it, or the type should reflect reality.
- No defensive checks for conditions the type system already rules out (`if (!agent) return` on a non-nullable parameter).
- No speculative `try/catch`. If you can't say what you're catching and why, don't catch.
- Optionality is a design decision. Distinct valid states → discriminated union, never an `{ isLoading; error?; data? }` bag. Intentionally empty → explicit `null`. Keep optionality at real boundaries.

## Types

- No `any`. No `as` casts to bypass errors. No `@ts-ignore` / `@ts-expect-error`. Narrow with `if` / schema validation; let the compiler check harder, not less.
- If an ArkType Type exists, the TypeScript type is `typeof Schema.infer`. Never hand-write a parallel type.
- One canonical type per concept. Layer-specific views are `Pick` / `Omit`, not duplicated fields.
- Name multi-property object shapes — no inline `Array<{ ... }>` or `Promise<{ ... }>` in signatures, returns, or generic args.
- Use string literal unions, not raw `string`, when the value is one of a known set. Catches typos at compile time.
- Object parameters past the obvious-name threshold: 3+ args, any boolean arg, any optional arg → object. `(thing, true, false, true)` is unreadable at the call site.

## Errors

- Throw typed error classes that carry the fields a caller would want to read. Plain `Error("Session not found")` collapses structured info into a string.
- Catch blocks branch on `instanceof` for what they can handle; rethrow the rest. No `catch (e) { return null }`.
- Separate user-facing copy from log/debug strings — don't make one string serve telemetry, logs, and the UI.
- Fail explicitly. If the caller asked for X and X isn't available, throw — don't silently substitute Y.
- Every fallible user action owns explicit pending, success, and failure UI. Console logs and unverified platform alerts do not satisfy this contract. See [testing.md](testing.md#fallible-user-actions).
- A capability advertised to a client means the current runtime can perform the action, not merely that its RPC handler exists. If an unavailable action needs explanatory UI, send the runtime fact or reason separately and keep the server-side refusal fail-closed.

## Density

- Nested ternaries are forbidden. A single ternary is fine only when both branches are a single identifier or trivial access (`x ? a : b`).
- Boolean expressions with 2+ clauses or mixed concerns → name the conditions.
- Object literals assemble pre-computed values; don't pack branching and lookups into property positions.
- Operations wrapping operations (`Object.fromEntries(arr.filter(...).map(...))`, `Math.max(...xs.map(...))`) → break into named intermediates.
- Max 3 levels of nesting (callbacks, views, control flow). Above that, extract.

## Structure and modules

- A directory is a module, not a namespace. One intentional public surface; internal files stay internal.
- Let the directory name carry its domain. Avoid repeating it in every child filename; deepen the path when one name has to do double duty.
- Filenames ending in `-utils`, `-helpers`, `-manager`, `-handler`, `-controller`, `-formatter`, `-builder` are a smell — the path didn't carry enough domain.
- Boundary returns answer the caller's question (active sessions), not "here's my storage" (every caller filtering the full list).
- One adapter means a hypothetical seam; two adapters means a real one. Don't define a port until something actually varies across it.
- Pass-through modules fail the deletion test — if removing the module makes callers go straight to what they wanted, delete it.
- Centralize policy. The same discriminator (`kind`, `status`, `presentation`) branched in 3+ files → policy table, not another `else if` per case.
- New features get a home before implementation. A feature smeared across 5 shared files is the same slop as a flat-peer namespace.
- When placement is unclear, say so and ask instead of dropping new files at the nearest root.

## Where a new feature goes

| What you add                                           | Where                                                                                                                                                                                                                    |
| ------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| A screen, panel tab or settings page                   | `packages/app/src/features/<name>/` with a `register…Feature` function called from `features/index.ts`, its fixtures in `dev/` and a README for what the code can't say ([app shell](../packages/app/src/app/README.md)) |
| App state read from a host                             | `packages/app/src/core/` (the host's store)                                                                                                                                                                              |
| A control two features share                           | `packages/app/src/ui/`                                                                                                                                                                                                   |
| Something OpenCode can't do                            | a folder in `packages/oc-plugin/src/<area>/`, its RPC registered from `src/index.ts`; the app reaches it through the call tunnel, with no new daemon RPC ([RPC names](protocol-compatibility.md#rpc-names))              |
| A shape the app and a host both read                   | `packages/protocol/src/`                                                                                                                                                                                                 |
| Work only the daemon can do (files, push, the machine) | `packages/server/src/`                                                                                                                                                                                                   |

Imports go one way: protocol, client, server, cli; in the app, `core/` imports no screen and `ui/` no feature. Lint and `packages/app/scripts/layers.test.mjs` hold both.

## Stores

- A hand-built store keeps its listeners in `createListenerSet` (`packages/protocol/src/listener-set.ts`). Expose its stable `subscribe` directly and start and stop the source in `first` and `last`. Keyed sets, sets that replay to a new subscriber and sets that isolate a throwing listener stay hand-built.
- The saved host's store owns OpenCode state. Reuse its narrow reads and focused demand paths; don't fetch a second session replica in a view.
- For hot collections, read structurally shared inputs once in the owner and pass keyed row models down, even in retained panels. Keep unchanged row objects and one cache per projection (see `createSessionTreeProjection` and `createRowNodes` in `src/core/model/tree.ts`). Equality checks don't stop selectors from running; a hot selector must be O(1) when its relevant inputs are unchanged.

## Reactive views

- Define components at module scope. Views render and dispatch; models own transitions. Keep values that drive the view in reactive state and nonreactive handles out of it.
- Derive values with tracked reads. Use effects for external work such as network, timers, and subscriptions, not cascades that compute state.
- A value that follows other signals and goes back to the derived one when they change is a `linkedSignal` (`git/commit-box.tsx`), not a signal and an effect that writes it. Keep the effect when the value depends on what happened before: a latch (`composer/tracks/background.tsx`), an accumulator, a counter, a timer or a hysteresis. A `computed` or `linkedSignal` runs when it is read, and `linkedSignal` gives its function no previous value, so a latch built on one misses a change nobody read. A `linkedSignal` per recycled list cell costs about 2.5 times the effect that resets the cell's signals (`sidebar/state.ts` `onRecycle`); keep the effect there.
- The effects of an event handler run once, after the handler: on a plain `View`, an `Input` (a press, a `TextField` change or submit) and an `nsh/base` component (`Button`, `Pressable`, `Switch`, `Tabs`, `Dialog` and the rest). Reads inside it see each write, and a component method it calls first runs the queued effects. Don't wrap a handler's synchronous writes in `batch` (`ui/controls/dev/handler-batch.test.tsx` pins it). Keep `batch` for code that also runs outside a handler: store and daemon events, timers, promise and resource callbacks (a write after an `await`). `keymap.bind` shortcuts call their handler outside the batch, so a function a shortcut reaches keeps its `batch`. A handler that reads, right after a write, a signal an effect copies from it sees the old value until the handler ends: read the source or derive it with `computed`.
- Debug builds log "a signal was written in an effect" and "in a component body", once per signal and also for a write that changes nothing (the check runs before the equality test). Most of what remains in our tree is intended: publishing view state into a store (`draft.setWritable`, `setFixedTabShown`), leases, timers and latches. Read the new warning when you add an effect that writes. How the cold-start ones were removed:
  - A value that only follows another is a `computed` or `linkedSignal` (`composer/ui/agent-controls.tsx`, `ui/controls/anchor-room.tsx`, `hosts/offline-note.tsx`). Count what happened since in a derived value too (`sidebar/branch-reader.ts` counts the app's returns).
  - A flag that says a service is mounted is a plain count made in the service's body and read where it is decided (`system/notifications.ts` `badgeOwners`).
  - A value that follows the route is set where the route changes, in one `batch` (`navigation/router.ts` `setEntries`), not by an effect that follows the route.
  - A write that has to follow the run goes through one `setTimeout(…, 0)` that coalesces the run's writes (`palette/state.ts`, `app/layout/bottom-clearance.ts`). A promise doesn't leave the run: the host runs a resolved promise's callback right after the effect's function returns.
  - Writes in `untracked` code of an effect aren't reported but still run the graph again (`registerAction`, the usage minute clock).
- `host.session(id)` reads the whole catalog signal, which every session's event writes, so a plain read of it (`const info = () => host.session(id)`) starts every reader over for any session's event, and each reader that builds views or objects rebuilds them. Hold the record in a `computed` where it feeds more than one read: the computed passes on only a change of the record, which is the same object for every session the event did not touch (`composer/controls.ts`).
- A load whose source is the signals it reads is `computed(async …)`: the latest run wins, the previous one is aborted through `info.signal`, and the last value stays while it loads again, so read `loading()` where the old value must not show (`timeline/rows/lightbox.tsx`). Keep a hand-written effect where the load debounces, keeps results per key or has to survive a source change (`palette/file-search.ts`, `files/components/filter-results.tsx`).
- `<Loading>` shows its fallback for the resources made under it. Our placeholders follow store state (`FilePanelLoading`, `PickerLoading`), which is not a resource, so they stay.
- Key reorderable or filterable lists by stable ID, never by array index. Give context stable values or accessors; read changing values narrowly, such as status rather than the whole session.
- Draw a list that can grow or update live with NSH's native `List`: stable keys, and plain arrays or correct splices. Write a custom `ReadonlyListSource` only when a test shows `List` can't do it.
- Hoist static literals to module scope with `as const`. Make cached identity depend on actual input data, not untracked mutable reads.

## Platform gating

Write shared code for macOS, iOS and Android. The `"web"` host is for tests, not a product target, except Trustme's web shell ([docs/trustme.md](trustme.md#web-shell-and-pwa)); don't add browser-only features, and gate what only that shell needs on `#trustme`, so Hoorse's web host keeps the Mac window's layout.

Use the shared gates in `platform/form-factor.ts`: `isNative` for native-only APIs, `isDesktop` for desktop paths, and `isCompact()` for layout. Compact means under 600 points, not UIKit's size class or a particular OS. Reserve explicit OS checks for APIs that require them. Guard access to browser or Node globals by actual host support, not `isDesktop`. See [the app shell README](../packages/app/src/app/README.md).

Keep small gates inline and separate genuinely different host implementations. Keep optional bridges injectable and gate actions on the capability: offer Browse only for the local daemon's host and when the shell supplies a folder picker. Follow [hover](hover.md) for pointer tracking and native action visibility.

## Retained panels

Use the shell's retained panels. If a gesture or layout wrapper owns visibility, wrap its contents in `RetainedPanelActivity`. Keep keyed roots in stable sibling order and include the newly active panel in the same update. Centralize subscriptions and gate external effects with `useRetainedPanelActive()`. Follow [native retention](mobile-panels.md#native-retention) when stopping hidden rendering.

Treat perpetual animations as subscriptions. Run them on the platform animation engine, share one clock per animation family, unsubscribe hidden panels without unmounting them, and stop the clock when its last active consumer leaves. Match updates to the visual cadence. See [running indicators](running-indicators.md).

## Retained panel measurements

Treat a non-positive width or height as unavailable geometry, never as a valid compact layout.

- Suspend geometry-derived updates while either measured dimension is non-positive. Preserve the last valid state until the surface reports positive geometry again.
- Guard the measurement boundary shared by all triggers, including layout callbacks, effects, content changes, and imperative remeasurement.
- Test hide and reveal on a real retained surface. Check the first visible frames, not just the settled layout.

## Touch controls

A control that its own action can remove or replace keeps the same mounted view, role, and hit target until all contacts end, even if it becomes logically disabled. Route touches to the control, not its changing children. Send uses `DiscButton`'s `onContact` and `held` for this, including when a long press sends before release.

Treat those contacts as one gesture: lock the operation at first contact and dispatch at most once, with the current handler and data only if that operation still applies. Use the press event, not stale hold state, to identify a gesture's touch press. Ignore unrelated touch presses; non-touch activation uses the current control. Clear a contact only on release, cancellation, or definitive loss (app/window deactivation, unmount, or a later touch event showing it's gone), never on a timer.

## Refactoring is a bolt-on test

- A change should look like a thoughtful edit to existing code, not a new layer next to it. New coordinator wrapping a coordinator, new flag bypassing the normal path, new helper duplicating an existing selector — stop and reshape instead.
- Refactors preserve behavior by default. No removing features to simplify code without explicit approval.
- Have a verification plan _before_ refactoring — name the invariants, confirm a test holds them, write one if not. See [testing.md](testing.md).
- Migrate all callers and remove old paths in the same refactor. No fallback behavior unless explicitly designed.

## Naming

- Names describe meaning, not mechanics. `submitForm` over `handleOnClickButtonSubmit`. `running` over `filteredArrayOfRunningSessions`.
- The right length is the shortest unambiguous in context. Inside a session module, avoid repeating `session` in every local name.
- Match the surrounding code's vocabulary. If the codebase uses `getX`, don't introduce `fetchX` / `retrieveX` for the same shape.
- Don't leak implementation into names — `getSession`, not `queryPostgresForSession`. If swapping the impl would force a rename, the name is wrong.
- Booleans read as yes/no questions: `isX`, `hasX`, `canX`. Avoid negative booleans (`isNotConnected`).
- `data`, `result`, `info`, `manager`, `temp` are smells — say what the thing _is_.

## Traps

- In NSH, a right-aligned child in an `items-end` column can keep its intrinsic width even when the column is capped.
  Cap the child against the column when its content must wrap, as with pasted text in a user message.
- A plugin RPC runs inside OpenCode, so its latency is its awaits times the event loop's delay, and a
  busy host (about ten running sessions) makes each await tens to hundreds of milliseconds. A handler
  that probes per project (`projects.list`: a stat each, and about a dozen filesystem calls for every
  icon-less one) idles at a few ms and took 10 to 14 s there. Measure the idle cost, then the same code with an event-loop
  hog beside it, and keep per-project answers in `ttlMemo` ([data model](data-model.md#plugin-storage)).
- Reserve disclosure geometry before paint ([stream disclosure state](agent-stream-disclosure.md#state-that-survives-a-remount)).
  For a virtualized picker, check the keyboard target against the viewport: `scrollToIndex` can
  use estimates before the row mounts. Stop retries without progress. Allow one late-mount
  correction only if the target is unchanged and the user has not taken over scrolling.
- Darwin rejects `ulimit -v`. Bound thumbnail rendering by source pixels, workers, wall time and
  output size ([OpenCode tunnel](security.md#opencode-tunnel)).
- `useFetchQuery` rejects `staleTimeMs: Infinity` at runtime, not in typecheck: give fetch
  queries a finite stale time.
- A `slice`/`endsWith` check on an append-built string flattens it, which makes the work O(n)
  again. Length plus resets is the design.
- The OpenCode SDK schema drops undeclared tool file fields. Use the tool metadata record for
  additive snapshot dimensions without changing native attachment content.
- Font smoothing: macOS `auto` draws text about a third heavier than `antialiased` at the same weight (body ink, measured at 1x). The code face's stack snaps 350 and 450 to a neighbouring face where SF Mono does not resolve (Menlo on the build Mac), so its weights keep their old numbers. NSH's plain `Text` with no weight class draws 400 whatever `fontWeight.normal` says; only class-based text follows the table. Measure ink per glyph in a frame before moving a weight token.
- Bundled fonts are Mac, desktop web and Android only: `registerFont` of a `?url` asset is async, so `App.tsx` awaits `prepareBundledFonts()` before `mount`: it reads `Storage` and registers only the saved bundled choice(s) before the first frame (System registers none; Settings picks register on demand). Static imports of all fonts made every Mac launch pay for all three (46–59 ms vs 26–30 ms first frame); lazy registration after mount swaps fonts visibly. NSH names a font by its name-table family (Inter 4.1 is "Inter Variable", not "Inter"), so resolve bundled choices from the registered family. NSH Android `registerFont` parses WOFF2 with skrifa and sets the `wght` axis via `Typeface.Builder.setFontVariationSettings` (range clamped 1–1000), so the same WOFF2 files draw at exact variable weights there too. iOS bundles no font: `package-mobile.sh` adds the `hoorse-no-bundled-fonts` resolve condition (`scripts/no-bundled-fonts.mjs`) to iOS mirrors only, so `#bundled-font-files` is `font-files-none.ts` and no asset ships; `check-bundled-fonts.mjs --none` checks it. Android keeps the fonts and checks them present. Packages built with a bare `nsh package` (not the script) would still carry the files.
- NSH `<If when>` chains nested over numeric or truthy values can leave a stale branch on screen
  when the value changes. Compute one state enum and render flat `<If when={state() === "..."}>`
  blocks. Lists use NSH's native `List` over plain arrays with stable keys; a custom
  `ReadonlyListSource` brought back a scroll bug (`461a23a`).
- A reader that runs for every visible folder must be bounded for the user's biggest folder: `~/coding`
  holds dozens of repositories, and the pill once read status plus 200 commits from each on every file
  write (about 280 s of daemon CPU a minute of writes). Coalesce file events, read only what is shown,
  gate on the app being visible, and pin the RPC count with a test (`features/git/dev/pill-reads.test.tsx`).
- `String.replace` interprets replacement patterns such as `$&`, `$1` when a group exists, and
  `$$`. Use a function replacer to insert user text literally.
- A daemon directory search on macOS must not open `~/Desktop`, `~/Documents` or `~/Downloads`: the system asks the
  user, nobody answers on a headless host, and every search behind the prompt answers empty at its 2 s deadline (Add
  project then showed no folders and sent a typed `~/path` raw). Bun 1.4.5's `fs.realpath` opens its path (it fails on a
  mode-000 folder; 1.5.0 does not), so `resolveExistingPaths` resolves an excluded folder's parent, never the folder.
- `Bun.write(path, data, { mode })` creates missing parent folders, where `fs.writeFile` fails with ENOENT. Bun 1.5.0
  applies `mode`; an earlier 1.5 build created the file 0644. Keep `writeFile` (or
  `createPrivateFileExclusive`) for every private file: the CLI client id, key files and an OpenCode registration (the
  daemon refuses one that is not private). The `org-bun` swaps lost the mode on the client id and on two fixtures, and
  only one fixture's test failed.
- The oc-plugin keeps `@types/bun` 1.4.4 (the embedded Bun's surface), so its type-aware lint types a source file
  against that surface. A fake of the wide `Plugin.Context` is `standIn<Plugin.Context>({...})` from
  `test-utils/stand-in.ts` (names checked, values not), the one place a cast is disabled for it.
- A `Scroll` that holds a text field and the control that acts on it sets `keyboardShouldPersistTaps="handled"`, as
  `BottomSheetScroll` does: without it, on Android the first tap while the keyboard is up only closes the keyboard.
- NSH's `ref.reveal` is dropped, not queued, while its view is hidden (wait for the scroll view's `onLayout` to
  report a width), and it animates on AppKit with Reduce Motion on, so pass `animated: !reduceMotion()`. Headless
  applies it at once: test the motion by spying on the call (`features/panel/dev/RevealEntry.tsx`).
