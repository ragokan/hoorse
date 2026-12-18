// Registers every feature package with the shell (routes, actions, panel tabs, settings pages).
// Owned by the integrator: feature agents export a register function from their folder, and it is
// called here once at startup, before the first frame.
import { trustme } from "#trustme";
import type { Core } from "../core";
import type { LocalDaemonSystem } from "./system";
import { configureFolderOpen, folderPickerAvailable, pickFolder } from "../app";
import { registerFilesFeature } from "./files";
import { registerPanelFeature } from "./panel";
import { registerSidebarFeature } from "./sidebar";
import { registerNewSessionFeature } from "./new-session";
import { registerSettingsFeature } from "./settings";
import { registerHostSettingsFeature } from "./host-settings";
import { registerHostsFeature } from "./hosts";
import { registerSystemFeature } from "./system";
import { registerPaletteFeature } from "./palette";
import { registerShortcutsFeature } from "./shortcuts";
import { registerHistoryFeature } from "./history";
import { registerSessionFeature } from "./session";
import { chooseHost, configureAddProjectBrowse, registerAddProjectFeature } from "./add-project";
import { registerAutomationsFeature } from "./automations";
import { registerMachineFeature } from "./machine";
import { registerBoardFeature } from "./board";
import { registerUsageFeature } from "./usage";
import { registerPushFeature } from "./push";
import { registerGitFeature } from "./git";
export { SystemServices } from "./system";

// Features that need the Core outside the component tree (actions, effects) take it as an argument.
// `localDaemon`: the Mac app's `hoorse-local-daemon` nshm (`loadNativeModules()`), for the local daemon it
// runs while open (src/features/system). The fixture and live dev apps pass none: no daemon to run.
export function registerFeatures(core: Core, options: { localDaemon?: LocalDaemonSystem | null } = {}): () => void {
  const disposers = [
    registerPanelFeature(),
    registerFilesFeature(),
    registerSidebarFeature(),
    registerNewSessionFeature(core), // core: Add to chat reaches drafts of sessions not on screen
    registerSettingsFeature(),
    registerHostSettingsFeature(), // fills the host pages and Logs; after registerSettingsFeature
    registerHostsFeature(),
    registerSystemFeature({ localDaemon: options.localDaemon, core }), // notifications, Dock badge, add host dialogs, local daemon
    registerPaletteFeature(),
    registerShortcutsFeature(),
    registerHistoryFeature(),
    registerSessionFeature(core),
    registerAddProjectFeature(),
    registerAutomationsFeature(),
    registerMachineFeature(),
    ...(trustme ? [] : [registerBoardFeature()]), // the Board: Hoorse and the beta only
    registerUsageFeature(), // fills Host › Subscriptions; after registerSettingsFeature
    registerPushFeature(core), // Android push: Expo token per connected host, notification presses
    registerGitFeature(), // the fixed Git side-panel tab (after Files, before the Work tab when present)
  ];
  // Trustme's screens, slots and overlays (the #trustme module is null in Hoorse and the beta).
  if (trustme?.registerFeatures) disposers.push(trustme.registerFeatures(core));
  // Add project › Browse opens the native folder panel (local host only; the flow decides).
  configureAddProjectBrowse(folderPickerAvailable() ? () => pickFolder() : null);
  // A folder the system opened the app with (`open -a Hoorse /path`): the host chooser, then a
  // new session in that folder on the chosen host (the default app's FolderOpenListener).
  configureFolderOpen({
    openFolder: (path, navigateTo) => {
      chooseHost(core, {
        title: "Choose host",
        onChooseHost: (hostId) => navigateTo({ kind: "new", hostId, folder: path }),
      });
    },
  });
  return () => {
    configureFolderOpen(null);
    configureAddProjectBrowse(null);
    for (const dispose of disposers.reverse()) dispose();
  };
}
