// The owner's private device settings: KEY=value lines in ~/.config/hoorse/devices.env, the file the package
// scripts source. The CI entry points load it so they see the same settings; variables already set win.
import * as fs from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export function loadDevicesEnv(
  env: NodeJS.ProcessEnv = process.env,
  file = join(homedir(), ".config/hoorse/devices.env"),
) {
  if (!fs.existsSync(file)) return;
  for (const line of fs.readFileSync(file, "utf8").split("\n")) {
    const match = /^\s*(?:export\s+)?([A-Za-z_]\w*)=(.*?)\s*$/.exec(line);
    if (!match) continue;
    const [, key = "", value = ""] = match;
    if (env[key] === undefined) env[key] = value.replace(/^(["'])(.*)\1$/, "$2");
  }
}
