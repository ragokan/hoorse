// The Command Center (Cmd+P): see README.md. `registerPaletteFeature()` registers its actions and
// mounts the overlay.
import { registerActions, registerOverlay } from "../../app";
import { openCommandCenter, toggleCommandCenter } from "./state";
import { CommandCenter } from "./ui/CommandCenter";

export { CommandCenter } from "./ui/CommandCenter";
export {
  closeCommandCenter,
  commandCenterContributions,
  commandCenterIsOpen,
  commandCenterScope,
  openCommandCenter,
  replaceCommandCenterContributions,
  toggleCommandCenter,
  useCommandCenterActions,
} from "./state";
export type { CommandCenterContribution, CommandCenterIcon } from "./logic/contributions";
export {
  AGENT_CONTROL_GROUPS,
  buildChoiceContributions,
  modelChoicePath,
  type CommandCenterChoice,
  type CommandCenterChoiceGroup,
} from "./logic/feature-contributions";
export { setFolderFileSearcher, type FolderFileSearcher } from "./file-search";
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
