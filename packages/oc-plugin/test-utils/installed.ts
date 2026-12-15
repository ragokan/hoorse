import { mkdirSync, symlinkSync } from "node:fs";
import { dirname, join } from "node:path";

/**
 * Links each package into `modules` from where `from` resolves it: the plugin's own node_modules,
 * or a parent's when the install hoists it, as Hoorse's workspace install does.
 */
export function linkInstalled(modules: string, names: readonly string[], from: string) {
  for (const name of names) {
    const link = join(modules, name);
    mkdirSync(dirname(link), { recursive: true });
    symlinkSync(dirname(Bun.resolveSync(`${name}/package.json`, from)), link, "dir");
  }
}
