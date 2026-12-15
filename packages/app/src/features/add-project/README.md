# Add project

The Add project flow (pick a host, then a folder: search, a typed path, Browse, or a new directory; no Clone), the Open project screen, and the host chooser.

`registerAddProjectFeature()` registers the `open-project` screen, the `agent.new` action (“Add project”, `mod+o`) that opens the flow, and two overlays: the flow and the host chooser. It returns a cleanup function.

## API

Exported from `index.tsx`:

- `openAddProject({ preferredHostId?, onSelect? })` opens or restarts the flow; `closeAddProject()` closes it. `onSelect(hostId, directory)` runs after the folder is chosen and the flow has closed. By default, `openNewSessionInFolder(hostId, directory)` opens New session in that folder.
- `chooseHost(core, { title?, filter?, onChooseHost, onNoHosts? })` filters saved hosts first. With none eligible, it calls `onNoHosts` (default: Add host) and returns `false`. With one, it calls `onChooseHost(hostId)` immediately. Otherwise it opens the chooser, with the local host first if eligible.
- `configureAddProjectBrowse(pick | null)` sets the folder picker for the local daemon's host; `null` disables Browse. `pick` resolves to an absolute folder path or `null`/`undefined` for no selection. The app passes the shell's `pickFolder` (`src/features/index.ts`); dev entries and tests leave Browse off unless they configure one.
- Custom mounts can use `AddProjectFlow`, `AddProjectFlowHost`, `HostChooserHost`, or `OpenProjectScreen`. Register the shared `AddProjectFlowHost` overlay once with `registerOverlay`.

## Gotchas

- **Typed paths.** Trailing slashes are stripped before opening (`/repo/app/` opens `/repo/app`), but `/` stays `/`. This avoids a duplicate spelling the daemon rejects.
- **`~` paths.** The typed row expands `~` against the host's home. The lookup starts when a `~` path is typed and retries after each settled keystroke until the host answers. Open this path also tries to expand `~`. In the dev entry, set the Storage key `@hoorse:dev/add-project-home` to `fail-once` to make the first home lookup fail.
- **Reconnecting host.** Directory searches check core's `hostReadState(store)`: `connecting` shows `Loading...`, `offline` shows `Host is not connected`, and returning to `online` re-runs the search instead of failing with `Unable to search directories`.
- **Host chooser.** It uses `ComboboxPopover` without a trigger or anchor, with search and ranked rows. Use Up/Down to move the highlight and Return to choose. Close by ID (`closeHostChooser(id)`) so a choice that opens another chooser leaves the new one open.

## iPad and Android

- **Open project screen** (`OpenProjectScreen.tsx`): opens the sidebar only on noncompact layouts. On compact, `CompactHeader` replaces `MenuHeader` and full-width tiles stack at the top; from `md` up, the tiles are centered side by side. Opening a folder calls `showMobileAgent()` before navigating to New session.
- **Add project flow** (`AddProjectFlow.tsx`): Browse (`canBrowse`) and the keyboard shortcut footer are gated on `isDesktop`. On native the input's return key is "go" and submits the active row. Android hardware Back steps back a page or closes the flow.
- **Host chooser** (`host-chooser.tsx`): below 600 pt the bottom sheet rests at 60% or 90% of the window height and does not autofocus search. Native rows use 44 pt touch targets. On native compact, no host starts highlighted; Return without an arrow key chooses the first host.
