// The Files feature: the side panel's Files tab (explorer) and file tabs (viewer). See README.md.
export { registerFilesFeature, openFileFromExplorer, fileTabTitle } from "./register";
export { revealInFiles } from "./state/explorer";
export { FileExplorerPane } from "./components/FileExplorerPane";
export { FilePane, type FileTarget } from "./components/file-pane";export { FileTabMenuItems } from "./components/file-tab-menu";
export { FILE_ACTIONS_MENU_WIDTH } from "./components/file-actions-menu";
