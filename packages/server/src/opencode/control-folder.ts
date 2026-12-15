import { mkdir, realpath } from "node:fs/promises";

export { controlFolder as defaultControlFolder } from "opencode-improved/control-folder";

// Unlike user-selected Locations, this private Location must match the plugin's physical
// control directory. OpenCode keys Locations by their exact path, including symlink aliases.
export async function prepareControlFolder(directory: string) {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  return realpath(directory);
}
