// The agents' computers at a glance (docs/trustme.md#agent-computers): whether they are on and with what budget, each
// computer's state, its memory on the host and its last command, and the end of their log, as one line of JSON. Reads only; it starts and
// stops nothing. Turning computers off is `"enabled": false` in <root>/computers.json. With --pull it pulls the image new
// computers start from instead (bootstrap.ts runs that last).
//   bun trustme/install/computers.ts [--root DIR] [--pull [--dry-run]]
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  listMachines,
  type Machine,
  pullImage,
  residentMiB,
} from "../opencode-plugin/src/sandbox/computer";
import { computersLogPath, readComputers } from "../opencode-plugin/src/sandbox/config";
import {
  Args,
  errorMessage,
  EXIT_FAIL,
  EXIT_OK,
  EXIT_USAGE,
  expandHome,
  homeDir,
  UsageError,
} from "./lib";

export interface ComputerRow {
  agent: string;
  state: string;
  cpus?: number;
  memoryMiB?: number;
  /** What the computer's process holds on the host now. */
  hostMiB?: number;
  /** Seconds since its last command started. */
  idleSeconds?: number;
  busy: boolean;
}

export interface ComputersStatus {
  on: boolean;
  reason?: string;
  budget?: {
    maxRunning: number;
    memoryMiB: number;
    cpus: number;
    idleMinutes: number;
    network: string;
  };
  computers: ComputerRow[];
  running: number;
  hostMiB: number;
  log: string[];
}

function row(machine: Machine, stateDir: string, now: number): ComputerRow {
  const busyDir = join(stateDir, "busy", machine.name);
  let idleSeconds: number | undefined;
  try {
    idleSeconds = Math.round((now - statSync(join(busyDir, ".last")).mtimeMs) / 1000);
  } catch {
    // Never ran a command.
  }
  // A command runs while its runner's process id file names a live process (opencode-plugin/bin/sh).
  const busy = (existsSync(busyDir) ? readdirSync(busyDir) : []).some((entry) => {
    if (!/^\d+$/.test(entry)) return false;
    try {
      process.kill(Number(entry), 0);
      return true;
    } catch {
      return false;
    }
  });
  const hostMiB = machine.state === "running" && machine.pid ? residentMiB(machine.pid) : undefined;
  return {
    agent: machine.name.slice(3),
    state: machine.state,
    ...(machine.cpus === undefined ? {} : { cpus: machine.cpus }),
    ...(machine.memoryMiB === undefined ? {} : { memoryMiB: machine.memoryMiB }),
    ...(hostMiB === undefined ? {} : { hostMiB }),
    ...(idleSeconds === undefined ? {} : { idleSeconds }),
    busy,
  };
}

export async function computersStatus(root: string, now = Date.now()): Promise<ComputersStatus> {
  const setting = readComputers(root);
  const options = setting.options;
  const machines = options && existsSync(options.smolvm) ? await listMachines(options) : [];
  const computers = machines
    .filter((machine) => machine.name.startsWith("tm-"))
    .map((machine) => row(machine, options!.stateDir, now));
  const logPath = computersLogPath(root);
  const log = existsSync(logPath)
    ? readFileSync(logPath, "utf8").trimEnd().split("\n").slice(-10)
    : [];
  return {
    on: setting.on,
    ...(setting.on ? {} : { reason: setting.reason }),
    ...(setting.on
      ? {
          budget: {
            maxRunning: setting.options.maxRunning,
            memoryMiB: setting.options.memoryMiB,
            cpus: setting.options.cpus,
            idleMinutes: setting.options.idleMs / 60_000,
            network: setting.options.network,
          },
        }
      : {}),
    computers,
    running: computers.filter((computer) => computer.state === "running").length,
    hostMiB: computers.reduce((sum, computer) => sum + (computer.hostMiB ?? 0), 0),
    log,
  };
}

export interface ImagePull {
  /** False only when the pull failed; the deploy goes on and the first new computer pulls the image itself. */
  ok: boolean;
  line: string;
}

/** Pulls the computers' image into <root>/computers with their size (pullImage), or says why not, in one line. */
export async function pullComputerImage(root: string, dryRun = false): Promise<ImagePull> {
  const setting = readComputers(root);
  if (!setting.on) return { ok: true, line: `computers off (${setting.reason}): no image to pull` };
  const o = setting.options;
  const what = `${o.image} for ${o.storageGiB} GiB computers`;
  if (dryRun) return { ok: true, line: `would pull ${what} into ${o.stateDir}` };
  const started = Date.now();
  try {
    await pullImage(o);
    return { ok: true, line: `pulled ${what} in ${((Date.now() - started) / 1000).toFixed(1)} s` };
  } catch (error) {
    return {
      ok: false,
      line: `warning: ${what} not pulled, the first new computer waits for it: ${errorMessage(error)}`,
    };
  }
}

if (import.meta.main) {
  try {
    const args = new Args(process.argv.slice(2), {
      values: ["root"],
      switches: ["pull", "dry-run"],
    });
    const root = resolve(expandHome(args.get("root", join(homeDir(), ".trustme"))!));
    if (args.has("pull")) {
      const pull = await pullComputerImage(root, args.has("dry-run"));
      console.log(pull.line);
      process.exit(pull.ok ? EXIT_OK : EXIT_FAIL);
    }
    const status = await computersStatus(root);
    console.log(JSON.stringify(status));
    process.exit(EXIT_OK);
  } catch (error) {
    if (error instanceof UsageError) {
      console.error(
        `${error.message}\nusage: bun trustme/install/computers.ts [--root DIR] [--pull [--dry-run]]`,
      );
      process.exit(EXIT_USAGE);
    }
    console.error(String(error));
    process.exit(EXIT_FAIL);
  }
}
