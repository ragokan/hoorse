# Keyboard shortcuts

Define default keys once in `packages/app/src/app/actions/defaults.ts`. Key sources use the same bindings as Help, Settings and hints. See [keyboard state](../packages/app/src/app/README.md#keyboard-state).

Shortcuts can't be rebound. Settings → Shortcuts lists the defaults. Examples here use Mac keys: `mod` means Command and Alt means Option.

Name actions in the [action catalog](menus.md#action-rows), not on individual bindings. Help, Settings, Command Center and menus share that metadata; Help lists rows in catalog order.

## Side panel keys

The shell handles Files, sidebar toggles, focus mode and new-session routing. The active panel gets first refusal on close and tab navigation. Closing a fixed tab hides the panel; previous/next wraps through Files, Git, Work when shown and the resource tabs. Help and hints show Cmd+Shift+[ / ] on Mac; Alt+Shift+[ / ] also works.

Toggle Both Sidebars opens both only when both are closed; otherwise it closes both. Cmd+N starts a session in the current folder, but opens the project chooser if the New session screen is already open. Keep session handlers with the focused route.

The shell can mount before the session's folder resolves, with no panel scope. A key declined in that interval is not replayed. Scope-free actions such as focus mode must work then: test by holding the folder reply and invoking the action before it arrives.

The [side panel](side-panel.md) owns slot lifecycle and confirmation.

## Command Center

Cmd+P opens Command Center without repeating when held. Search commands, folders and sessions across connected hosts. All starts with the three most recently active folders. Workspaces lists folders and active sessions; a title match can also surface its folder, even from the archive. Chats and folders are dated and ordered by their last run, so marking an old chat unread or renaming it does not make it look recent. Show a loading notice while archive results are pending. Archived sessions appear only as pasted-reference matches; otherwise open or restore them in [History](history.md).

A standalone `ses_` ID, `@session:` mention, `opencode://session/<id>` link or `hoorse://h/<host>/s/<id>` link triggers an ID lookup. `opencode://` is paste-only, not a registered scheme. A foreign site's URL is ordinary text even if its path matches. Decode link segments once; malformed escapes and text a URL parser would repair (spaces, tabs, newlines, backslashes, dot segments or characters it would encode) are ordinary search. Don't look up IDs over 256 characters.

A Hoorse link queries only its named host; other references check all saved hosts, skipping disconnected hosts until they connect. Use native `session.get`, not Hoorse RPC. Read afresh on each opening, surface refusals immediately and retry once if the connection drops mid-read. All and Workspaces show only the matches, one named row per matching host; archived matches open read-only. A miss doesn't wait for offline hosts.

Match on word or field starts; finishing a word doesn't boost a command. Equal folder and session matches stay in activity order. Selection follows the first match until loading finishes or the user moves it, then stays on that row through later updates. With focus in search, Tab and Shift+Tab cycle tabs. Up and Down select a result; Enter opens it. Alt+Down moves focus to the selected row so Tab can reach other controls. Announce the active tab and selected row.

Actions includes query-only commands that stay out of All's initial list. Files searches the current folder through OpenCode and opens results in the existing side panel. It is omitted without a folder. Space removes the focused Files chip; Backspace on an empty Files query returns to All.

Rename opens the existing rename sheet, as does Cmd+Shift+R; only a sidebar row's own Rename edits in place. Archive archives the session and its descendants without asking, and asks for confirmation only when running work would stop. Agent settings remains searchable from the Command Center without focusing the covered composer.

**Jump to earlier prompt** searches the complete native index of user messages and automation wakes, including unloaded prompts, and uses the Chat outline's paging and scroll path. It remains available through Search on phones with the outline off. Run **Side chat** from Command Center.

**Rewind latest turn** returns its prompt and attachments to an empty composer. The **and files** variant also asks OpenCode to restore files. Both require confirmation and a current, idle chat.

Don't prepare the catalog or track its sources while Command Center is closed. On opening, use fresh rows for selection and focus the visible editor in time for the first keystroke. Ranking and highlights must not delay input acceptance. Close Command Center before presenting another sheet.

The median input-acceptance budget is 50 ms, including animation. On an idle machine running a production build, set up observation before startup and send the opening shortcut and first character as real keystrokes without waiting for focus. Measure result rendering separately ([opt-in measurements](testing.md#opt-in-measurements)).

## Sending

Enter sends; while a turn runs, Enter steers it. There is no Steer/Queue preference. Alt/Option+Enter queues a follow-up first while a turn runs, and sends while idle. Cmd+Enter queues a draft while a turn runs. With no text or attachments and a running turn, Cmd+Enter steers the next queued prompt; plain Enter does nothing. Queue first and each queued row's Send now are also touch controls.

The queue also lists what another agent queued for the chat (another chat's message, a parent's
`subagent_send`), with the sender, and the transcript shows it once it is delivered. Those are not
the user's prompts: Queue first and Cmd+Enter pass over them, and Queue first neither copies nor
cancels them, since a copy under a new ID loses the sender's receipt.

Reserve Queue first's row only while prompts are queued, and keep it visible but disabled when
it cannot act. Starting or stopping execution must not change composer height or move a question's
Submit control; native child-completion reactions can restart a parent while its question is open.

Keep queue cleanup separate from draft submission; see [execution](agent-lifecycle.md#execution).
On Mac, match Option-modified letters by physical key. Leave AltGraph text entry to the editor.

The composer's Return acts once however long it is held: consume repeats of a Return that sends, queues or steers so they neither act again nor type into the emptied composer. Shift+Enter still repeats its newline. On the touch keyboard, Return inserts a newline; use the Send button to submit.

In the New session title, a fresh hardware Return moves focus to the composer on release, so its repeats stay in the title. IME confirmation must not advance focus. The touch keyboard's Next action advances on submit.

The model-picker shortcut applies only in the composer or its picker. Thinking-effort cycling requires composer focus and multiple levels; Shift+Tab cycles mode when the composer has focus.

## Badges and routing

Hold the modifier for the effective session-number shortcut for 150 ms to reveal badges in sidebar order. Release, Shift or loss of focus clears them. Previous/next session wraps in sidebar order. Use the action registry and check current focus and availability; hidden or unfocused owners must not claim keys. An unbound action has no badge.

The Settings shortcut toggles it; on wide layouts Escape returns to the remembered session. Shortcut Help stays out of text inputs and cannot open over an active picker.

Move to background claims its key only when the focused session has an eligible foreground command or Code Mode script (after three seconds); otherwise the key remains available to its usual action. Overlay and Command Center ownership still take precedence. The pill works without a keyboard; on layouts that show shortcut hints, show only the binding that wins in context and omit the pill hint on compact layouts. See [native background commands](opencode.md#background-commands).

Escape Escape stops a running turn in the active conversation. When an overlay or single-key action consumes a press, clear chord progress so the press cannot arm a later chord.

## Overlay ownership

Use the shell's overlay-key API (`packages/app/src/app/input/overlay-keys.tsx`). The top painted overlay gets first refusal before ordinary shortcuts. Carry the opener's layer through portals and shared hosts; resolve a global dialog's layer when it opens rather than fixing it at the root. See [overlay keys and focus regions](../packages/app/src/app/README.md#overlay-keys-and-focus-regions).

Non-modal overlays claim only the keys they handle. Dialogs and sheets claim every key, even under an open menu or picker. Use modal claims for rename and form dialogs, Add project, the host chooser and the image lightbox so unhandled keys cannot act on the page behind them. A `confirmDialog` is the system's alert and takes the keys itself. An `allowedActions` exception must act on the dialog itself: Cmd+O restarts Add project. If an allowed action uses a chord, its prefix must work under the modal.

Dialogs keep focus inside while open. Hover-only overlays should not move focus. On close, restore focus once the target can receive focus and caret events, unless the closing action already moved it, for example to a new inline editor. For overlays that remain mounted, restore before hover handling resumes.

Command Center claims its own keys and exposes `commandCenterOpen`; actions that must stand down use the registry's `commandCenter` condition. The palette owns arrows, Enter and Escape while open; IME confirmation stays with the input. Don't add parallel global Escape handlers; dialogs and sheets already own Escape.

## History list

Don't introduce a History focus scope: it would switch off bindings that use `other`. Select All belongs to the focused list in `other`, not a text editor or the composer. See [History's keyboard ownership](history.md#selection).

History claims Escape only while its list owns keys and has an active selection. It stands down if a drawer covers the list, a bulk action is in progress or an overlay owns Escape. `settings.close` uses Escape outside Command Center in every focus scope, a text field included; a field with its own Escape (`onEscape`) takes the press first.

## Board

Cmd+F opens the Board's search and puts the focus in it, or takes the focus into it when it is open, while the Board page shows; an item page open over the list takes the key back. Escape in the field clears the search and closes it. The Board binds the key itself (`features/board/filters/search.tsx`), as the chat binds its own Cmd+F, so the action catalog and Help don't list it.

## Focus scopes

Register editing surfaces through the shared focus API (`focusScopeHold`). Scope comes from the
focused surface and top overlay, not from whichever component last handled a key. `BareInput`,
`TextField` and `SearchField` hold `editable` while focused and the composer holds
`message-input`; a bare NSH `Input` holds nothing, so build a new field from one of those. NSH's
`Command` search field reports no focus, so the pickers built on it don't set a scope.

A sidebar row's inline rename field is such a surface: a focused `BareInput` resolves to the
`editable` scope, which interrupt skips, and Escape cancels the rename while Enter or blur saves it. Escape during IME composition belongs to the IME. Enter and
Escape return focus to the row; a blur leaves it where the user sent it. Bindings without a scope
still run, and anything that takes focus from the field, such as Command Center or a dialog,
saves it as a blur does.

Editable text keeps Cmd+[ / ] and Cmd+Shift+G. Session navigation yields in single-line, multiline and other editable surfaces.

On wide pointer layouts, chat-open composer autofocus must not steal focus from another editor or from a control the user reached by keyboard or pointer. Bound any retry while the composer becomes focusable. Programmatic restoration to a row or opener does not count as a user focus move. Don't autofocus on touch or compact layouts. In tests that press keys on another control after opening a chat, let initial autofocus settle first.
