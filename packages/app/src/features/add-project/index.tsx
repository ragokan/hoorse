// Add project: the flow that picks a host and a folder (search, typed path, browse, new directory),
// the Open project screen, and the host chooser. See README.md.
//   registerAddProjectFeature() registers the `open-project` screen, the `agent.new` action (⌘O, Open
//   project: opens the flow) and the flow's and chooser's overlays.
import { registerAction, registerOverlay, registerScreen } from "../../app";
import { AddProjectFlowHost } from "./AddProjectFlow";
import { openAddProject } from "./flow-store";
import { HostChooserHost } from "./host-chooser";
import { OpenProjectScreen } from "./OpenProjectScreen";

export { AddProjectFlow, AddProjectFlowHost, type AddProjectFlowProps } from "./AddProjectFlow";
export { configureAddProjectBrowse } from "./browse";
export {
  addProjectRequest,
  closeAddProject,
  openAddProject,
  openNewSessionInFolder,
  type OpenAddProjectInput,
} from "./flow-store";
export {
  chooseHost,
  closeHostChooser,
  HostChooserHost,
  hostChooserRequest,
  type ChooseHostInput,
  type HostChoiceHandler,
  type HostFilter,
} from "./host-chooser";
export { OpenProjectScreen } from "./OpenProjectScreen";

export function registerAddProjectFeature(): () => void {
  const offs = [
    registerScreen("open-project", () => <OpenProjectScreen />),
    registerAction({ id: "agent.new", run: () => openAddProject() }),
    registerOverlay(() => <AddProjectFlowHost />),
    registerOverlay(() => <HostChooserHost />),
  ];
  return () => offs.forEach((off) => off());
}