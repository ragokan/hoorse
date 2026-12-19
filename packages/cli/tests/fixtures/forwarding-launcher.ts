// Run only by 49-test-cleanup-interrupted.test.ts. A launcher like scripts/cached.ts's
// spawnForwarding: it runs its arguments in its own group and passes SIGINT, SIGTERM and SIGHUP on, so
// a terminal's Ctrl-C, sent to that group, reaches the command twice. It exits as the command did.
import { constants } from "node:os";

const command = Bun.spawn(process.argv.slice(2), { stdio: ["inherit", "inherit", "inherit"] });
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const)
  process.on(signal, () => command.kill(signal));
const code = await command.exited;
const by = command.signalCode;
let status = code;
if (typeof by === "number") status = 128 + by;
else if (by) status = 128 + constants.signals[by];
process.exit(status);
