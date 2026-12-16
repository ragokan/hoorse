import { homedir } from "node:os";
import { join } from "node:path";

/** Where OpenCode registers its shared service. Like OpenCode 2.4.3, an empty XDG_STATE_HOME is unset. */
export function registrationFile(env: NodeJS.ProcessEnv = process.env, home = homedir()) {
  return join(env.XDG_STATE_HOME || join(home, ".local/state"), "opencode/service.json");
}
