import path from "node:path";
import { runManagerOutputCapture } from "../src/server/manager-output.js";

async function main() {
  const home = process.argv[2];
  if (!home || !path.isAbsolute(home)) throw new Error("Manager output requires an absolute home");
  await runManagerOutputCapture(home);
}

void main().catch(() => {
  // Never echo argv or the upstream transcript if private collection cannot start.
  process.stderr.write("Hoorse manager output collection failed\n");
  process.exitCode = 1;
});
