# Automations

The `automations` (all hosts) and `host-automations` (one host) screens: the list, Active / Done, the
host filter, pause / resume / delete, automation details, run history and Go to session. Agents create
automations through their tools; there is no New automation form. Both screens read
`hostAutomations(host)` from `src/core/ext`.

The routes are `{ kind: "automations", status? }` and `{ kind: "host-automations", hostId, status?,
sessionId? }`. `status` is the first filter; `sessionId` scopes the list to the automations that session
created. Each param is part of the route, so a change makes a new screen.

This feature registers no Command Center entries.

## Rules

- **Moving between hosts** replaces the route and keeps the filter: picking a host on a host's list opens
  `host-automations` for it, "All hosts" opens `automations`. Show all on this host replaces the route
  without `sessionId`.
- **Compact layout**: Below 600 pt, the header switches to its compact layout and details open as a
  bottom sheet. Wider windows and macOS use a centered details dialog.
- **Details navigation** waits for `Dialog`’s `onDismiss`, after the fade. For an archived session,
  Go to session uses the archived route (`{ kind: "session", …, archived: true }`). Headless tests
  report dismissal 250 ms after close; native macOS dialog timing was not verified.
- **Detail reads** are NSH `resource`s keyed by host and automation (the sheet) or session (each link): read once
  the sheet is open and the host connected, again on a reconnect or Retry, not when another host's state changes.
  An error stays up until a read gives a value; Retry does nothing while the host is offline.
- **Data demand**: the lists are read while the screen shows and the app is seen (`whileAppDataActive`),
  and read again when the app comes back.
- **Automatic Claude resumes**: after each pause, resume or delete, done or failed, the automation's
  session reads its resumes again (`host.poolResume(sessionID).refresh()`, `refreshPoolResume` in
  `model.ts`).
- **The host filter** (2+ hosts) retries offline hosts when it opens (`retryOnOpen`).
