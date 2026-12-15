// "Browse" (Choose or create a directory in Finder): the app asks the desktop shell for a native
// folder picker (`getDesktopHost()?.dialog?.open({ directory: true, createDirectory: true })`) and
// offers the method only in the desktop shell on the local daemon's host. The app wires it at startup
// (src/features/index.ts: `configureAddProjectBrowse` with the shell's `pickFolder`); without a picker
// (dev entries, tests) Browse is not offered.
// `configureAddProjectBrowse(pick)`: `pick` resolves to an absolute folder or null.
import { signal } from "nsh";

const picker = signal<(() => Promise<string | null | undefined>) | null>(null);

/** Whether a folder picker is configured (Browse shows for the local daemon's host then). */
export const browseAvailable = () => picker() !== null;

/** Sets (or clears, with null) the folder picker Browse uses. */
export function configureAddProjectBrowse(pick: (() => Promise<string | null | undefined>) | null): void {
  picker.set(pick);
}

/** browseProjectDirectory: the folder the user picked, or null when they cancelled. */
export async function browseProjectDirectory(): Promise<string | null> {
  const pick = picker();
  if (!pick) return null;
  return (await pick()) ?? null;
}