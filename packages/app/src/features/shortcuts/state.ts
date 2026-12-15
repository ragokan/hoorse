// The shortcut help dialog's open state (keyboard-shortcuts-store `shortcutsDialogOpen`).
import { signal } from "nsh";

const openSignal = signal(false);

export const shortcutsDialogOpen = (): boolean => openSignal();

export function openShortcutsDialog(): void {
  openSignal.set(true);
}

export function closeShortcutsDialog(): void {
  openSignal.set(false);
}

export function toggleShortcutsDialog(): void {
  openSignal.set(!openSignal());
}
