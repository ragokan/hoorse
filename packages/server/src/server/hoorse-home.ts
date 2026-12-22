import os from "node:os";
import path from "node:path";

function expandHomeDir(input: string): string {
  if (input.startsWith("~/")) {
    return path.join(os.homedir(), input.slice(2));
  }
  if (input === "~") {
    return os.homedir();
  }
  return input;
}

export function resolveHoorseHome(env: NodeJS.ProcessEnv = process.env): string {
  const raw = env.HOORSE_HOME?.trim() || "~/.hoorse";
  const resolved = path.resolve(expandHomeDir(raw));
  return resolved;
}
