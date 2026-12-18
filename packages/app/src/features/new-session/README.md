# New session

The launcher for `{ kind: "new", hostId, folder?, draftId? }` shows **Title (optional)**, **Host**, **Project**, **New worktree** (git projects only) and the composer. Create starts a session in the selected project folder with the shown setup, with or without a first prompt.

- **New worktree** is off on every open. On, it shows **Worktree name (optional)**, and Create calls OpenCode's `worktree.create` for the project first, then starts the session in the returned folder ([New sessions](../../../../../docs/agent-lifecycle.md#new-sessions)). Its error (start command, name clash, an older daemon) shows like a failed Create, and the choice stays on for the retry. A worktree made before a failed session create stays; the retry makes another.

- The title is local to the form, trims on Create, and is omitted when blank so OpenCode can name the session from its first prompt. Return (Next on mobile) focuses the composer. The title field is a badge on wide layouts (28 pt minimum) and a filled 44 pt field on compact layouts.
- The Project picker lists neither hidden nor throwaway projects ([data model](../../../../../docs/data-model.md#plugin-storage)). Its rows have no Hide action; hide or show a project in Settings › Projects. The chip and picker rows show a project's image with the sidebar's `ProjectIcon` (16 pt), falling back to its letter tile only when the project has no icon.
- An error creating the session stays above the launcher composer. Once the session exists, the launcher hands it the draft and opens it as the prompt goes out. If the first prompt fails, the session composer shows the error and retries the same prompt ID in that session.
- On open, the draft's saved selection takes precedence over the host's remembered Agent and model in `preferences.ts`; Mode is never remembered. Agent and model are saved on pick and at Create. A failed preference save shows a toast without blocking Create. An Agent the host no longer lists or a retired model falls back, and a typed folder-missing error triggers project fallback. Switching hosts keeps the prompt.
- Below 600 pt, Host and Project stack above the MCP rail; the title and editor sit in the bottom dock. The dock accounts for the keyboard and safe areas. After two rendered lines, the same editor can open fullscreen. A failed Create keeps the draft and error in the dock, including in fullscreen. The native picker sheets offer Add host and Add project, respectively. On wide iPad, the launcher is centered and keeps touch-sized composer controls.

## Integration

- `registerNewSessionFeature(core)` registers the screen and Add to chat.
- Use the route's `folder` to open on a given project.
- `newSessionDraft(hostId, submit, draftId?)` selects the persisted draft for that host and ID. Without an ID it opens the host's default draft. Each has its own text, files and setup; Create adopts it into the new session.
- **Fork with transcript**: `src/features/session/turn-actions.ts` forks at the selected message boundary and calls `prepareNewSessionDraft` to attach `Chat history.txt` to a fresh draft on the source host and folder, leaving the host's default draft untouched. Agent, model and permissions each fall back to the source session's value if unset in the current selection. Navigate only after preparation succeeds; on failure the mounted session composer shows the error inline. Use `showComposerError(ref, error)` from `../composer` for errors outside a session action.
- On the native session screen, the compact header floats above the inset transcript and is hidden in fullscreen.

## Verification

`nsh test src/features/new-session/new-session.test.tsx` uses the composer's fixture entry. It also checks catalog refresh, the first request on Create, delayed or missing Agent lists, and the background-failure toast. Mobile cases in `../composer/dev/mobile.test.tsx` check field order and safe-area placement on Android (412×915), full iPad in both orientations, and iPad Split View. See [Composer verification](../composer/README.md#verification) for the device command.

## Gaps

- Add project can move the launcher to another host; the fixture's secondary host is offline.
- Import session is not available in the NSH launcher.
- NSH reports the title field's Return as a submit; held Return and AppKit IME are unverified.
