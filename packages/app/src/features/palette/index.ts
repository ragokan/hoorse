// The Command Center (Cmd+P): see README.md. `registerPaletteFeature()` registers its actions and
// mounts the overlay.
import { registerActions, registerOverlay } from "../../app";
import { openCommandCenter, toggleCommandCenter } from "./state";
import { CommandCenter } from "./ui/CommandCenter";

export { useCommandCenterActions } from "./state";
export { setFolderFileSearcher } from "./file-search";
export { startNewSession } from "./sources";

/** Registers `command-center.toggle` (Cmd+P) and `command-center.files` and mounts the Command Center. */
export function registerPaletteFeature(): () => void {
  const offActions = registerActions([
    { id: "command-center.toggle", run: () => toggleCommandCenter() },
    { id: "command-center.files", run: () => openCommandCenter("files") },
  ]);
  const offOverlay = registerOverlay(CommandCenter);
  return () => {
    offActions();
    offOverlay();
  };
}
