// Shortcut help: the Shift+? dialog of every binding (components/keyboard-shortcuts-dialog.tsx).
// `registerShortcutsFeature()` registers `shortcuts.dialog.toggle` (Shift+?) and mounts the dialog.
// See README.md.
import { registerAction, registerOverlay } from "../../app";
import { toggleShortcutsDialog } from "./state";
import { ShortcutHelpDialog } from "./ui/HelpDialog";

export { ShortcutHelpDialog };
export { closeShortcutsDialog, openShortcutsDialog, shortcutsDialogOpen, toggleShortcutsDialog } from "./state";
export {
  buildShortcutHelpSections,
  filterShortcutHelpSections,
  shortcutSearchText,
  type ShortcutHelpRow,
  type ShortcutHelpSection,
} from "./help";

/** Registers the dialog's action and mounts the dialog; returns a function that removes both. */
export function registerShortcutsFeature(): () => void {
  const offAction = registerAction({ id: "shortcuts.dialog.toggle", run: () => toggleShortcutsDialog() });
  const offOverlay = registerOverlay(ShortcutHelpDialog);
  return () => {
    offAction();
    offOverlay();
  };
}
