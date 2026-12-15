# Shortcut help

The **Shortcuts** dialog opens with Shift+/ (shown as "?") or from the Command Center's "Keyboard shortcuts" row (`openShortcutsDialog`). Call `registerShortcutsFeature()` once at startup: it registers `shortcuts.dialog.toggle` and the dialog (`registerOverlay`).

Shortcuts can't be rebound. Help lists the shipped keys, and nothing reads shortcut overrides.

## Rows

Below the header search, each section has a bordered card. `help.ts` builds rows from `DEFAULT_ACTIONS` entries with a `section`, in catalog order within each section. `HELP_IDS` supplies row test IDs and display keys. Actions without keys show "Not set"; Shift+/ shows as "?", and Jump to session's nine digit keys show as ⌘1-9. The Settings feature (`src/features/settings`) owns Settings › Shortcuts and uses the same `buildShortcutHelpSections()`.

Search matches labels, notes, hidden catalog keywords, and key spellings: `cmd p` and `command+p` both find ⌘P. A matching section title keeps all its rows. Search takes focus on open, so Shift+/ types into the field rather than toggling the dialog. Closing the dialog clears the query.

## Escape

While focus is in the `registerOverlay` dialog, the overlay focus scope owns Escape and `settings.close` stands down. If search has focus, its `SearchInput onEscape` closes Help; otherwise the UI Dialog handles Escape. Over Settings, the first Escape closes Help and leaves Settings open; the second closes Settings.

## iPad and Android

On iOS and Android, the Command Center omits the "Keyboard shortcuts" row (`useHardwareKeyboardPresent` is false), and `Kbd` draws no chips ([palette README](../palette/README.md)). `formatShortcut` follows `getShortcutOs`: iOS uses Mac spelling and Android uses non-Mac spelling (e.g. `Ctrl+Shift+K`). In compact layout, the dialog is a sheet. The search field starts 16 + 8 pt in from the content's padding and extends to its right edge.

## Checks

From `packages/app`, run `nsh test src/features/shortcuts/help.test.ts` for row and search rules and `nsh test src/features/shortcuts/dev/shortcuts.test.tsx` for dialog behavior.
