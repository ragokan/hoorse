# Settings

The settings route's screen and the device pages Appearance, Shortcuts and About. Hosts and system pages live in `../hosts` and `../system`. Device preferences belong to `src/app`, not to individual hosts.

Host and host-settings forms share `src/ui`'s `FormDialog`. Footer errors are alerts above equal-width Cancel and Submit buttons. While pending, both buttons are disabled and the dialog cannot be dismissed; Submit uses `loading` unless a `pendingLabel` is supplied.

`registerSettingsFeature` (called once from `src/features/index.ts`) registers the `settings` screen and fills the default device pages `appearance`, `shortcuts` and `about` (`fillSettingsPage`).

The detail's `PageLayout` takes `corners="top-right"`: the 320 pt settings sidebar holds the traffic lights in wide layout, so the detail has no `MenuHeader` inset.

Settings search opens the Command Center. The Host group's **Switch host** picker has no search and opens below the row, start-aligned and at least 240 pt wide. It marks the selected host with a check and shows each host's status dot and active connection (`Local` for a socket, the address for TCP). The selection scopes the host pages. **Add host**, last in the list, opens Direct connection immediately.

**Appearance** clamps font sizes on commit, reverts invalid sizes and sanitizes font family input. The TypeScript diff preview uses the theme's syntax colours on the code well and follows the draft code font size.

**No General page.** The General settings are fixed at their defaults: Enter sends, a running turn steers, Alt/Option+Enter queues, reasoning stays collapsed, tool calls collapse into a summary line per run, and the Chat outline is on. A stored record that still has their keys is rewritten on load (`RETIRED_KEYS` in `app/settings/device-settings.ts`). The `general`, `chat` and `terminal` addresses open Saved hosts; `sidebar` opens Appearance.

Host settings has no Subscriptions page; see `../usage`.

**Shortcuts** is read-only. `pages/shortcuts.tsx` uses `buildShortcutHelpSections` from `../shortcuts` to list the shipped `DEFAULT_ACTIONS` keys by section, with “Not set” for unbound actions. Saved overrides do not affect the list.

**About** (last of This device) shows the app's version, then each saved host's version or status (`hostVersionStatus` from `../hosts/model`, the same text Saved hosts shows). Opening it, like opening the Host picker, retries offline hosts.

## Dev and tests

From `packages/app`, build the isolated entry with `nsh build src/features/settings/dev/Entry.tsx -o .nsh/settings-out`. Run the headless tests with `nsh test dev/settings.test.tsx`.

`dev/Entry.tsx` installs this package, `hosts` and `system` over `createFixtureCore()` or a non-connecting `createCore` (`registry` or `saved` mode). In `saved` mode, tests seed hosts in `core.hosts.v1`. The entry header documents storage keys and fakes for the probe, `hoorse` CLI and notifications.

## Gaps

- **Host pages**: Saved hosts and each host's page are `src/features/hosts`; Projects, Agents, Models, MCP servers and Logs are filled by `src/features/host-settings`. The dev entry doesn't install `host-settings`, so those pages show their title over an empty body.
