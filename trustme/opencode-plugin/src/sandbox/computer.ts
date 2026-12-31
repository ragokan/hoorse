// Each agent's computer: a smolvm microVM (github.com/smol-machines/smolvm, Apache-2.0) that sees only the agent's folder,
// started when a command needs it and stopped when idle (docs/trustme.md#agent-computers). The machines' disks and
// smolvm's own state live in <root>/computers, outside every agent folder, so nothing in a computer can change its own
// settings. One registry per process: OpenCode loads the plugin once per agent folder, and they share it.
import { execFile, execFileSync } from "node:child_process";
import {
  appendFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  unlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { isRecord } from "../record";
import { type AgentFolder, machineName, mayBeWritable, within, WRITABLE_FOLDERS } from "./policy";

export interface ComputerOptions {
  /** The smolvm command (the release's `smolvm` wrapper script). */
  readonly smolvm: string;
  /** smolvm's state and the machines' disks (SMOLVM_DATA_DIR): <root>/computers. */
  readonly stateDir: string;
  /** The OCI image every new computer starts from. */
  readonly image: string;
  readonly cpus: number;
  readonly memoryMiB: number;
  /** The computer's own disk and its overlay, in GiB (sparse: only what is written takes space). */
  readonly storageGiB: number;
  readonly overlayGiB: number;
  /** "internet": the public internet only (LAN, the host, the tailnet and cloud metadata blocked); "none": no network. */
  readonly network: "internet" | "none";
  /** A computer with no command for this long is stopped. */
  readonly idleMs: number;
  /** At most this many computers run at once; starting another stops the longest idle one. */
  readonly maxRunning: number;
  readonly startTimeoutMs: number;
}

/** The budget when computers.json names none (sandbox/config.ts): sized for a 16 GiB host that runs other services. */
export const COMPUTER_DEFAULTS = {
  image: "alpine:3.22",
  cpus: 2,
  memoryMiB: 768,
  storageGiB: 8,
  overlayGiB: 4,
  network: "internet",
  idleMs: 10 * 60_000,
  maxRunning: 3,
  startTimeoutMs: 60_000,
} as const;

/** What the household reads when a computer can't take a command; the model passes it on. */
export const NOT_STARTED =
  "This agent's computer couldn't start, so the command didn't run. Please try again in a minute.";
export const ALL_BUSY =
  "Every agent computer is busy right now, so the command didn't run. Please try again in a minute.";

export interface Machine {
  name: string;
  state: string;
  pid?: number;
  memoryMiB?: number;
  cpus?: number;
  /** The host folders it may write; absent when smolvm doesn't say. */
  writable?: string[];
}

export class ComputerError extends Error {
  constructor(
    readonly plain: string,
    detail: string,
  ) {
    super(detail);
  }
}

/** The environment every smolvm call gets: nothing of OpenCode's own (its passwords and keys stay out). */
export function smolvmEnvironment(
  options: Pick<ComputerOptions, "stateDir">,
): Record<string, string> {
  return {
    PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
    HOME: join(options.stateDir, "home"),
    SMOLVM_DATA_DIR: options.stateDir,
    LANG: "C.UTF-8",
  };
}

/** Runs smolvm with its own environment; rejects with its error text. */
export function runSmolvm(
  options: Pick<ComputerOptions, "smolvm" | "stateDir">,
  args: string[],
  timeoutMs = 30_000,
): Promise<string> {
  return new Promise((done, reject) => {
    execFile(
      options.smolvm,
      args,
      { env: smolvmEnvironment(options), timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024 },
      (error, stdout, stderr) => {
        if (error)
          reject(
            new Error(`smolvm ${args.slice(0, 2).join(" ")}: ${stderr.trim() || error.message}`),
          );
        else done(stdout);
      },
    );
  });
}

/** The image and the size of every computer. The image pull shares them: smolvm prepares an image per disk size. */
function machineArgs(
  o: Pick<ComputerOptions, "image" | "cpus" | "memoryMiB" | "storageGiB" | "overlayGiB">,
): string[] {
  return [
    "--image",
    o.image,
    "--cpus",
    String(o.cpus),
    "--mem",
    String(o.memoryMiB),
    "--storage",
    String(o.storageGiB),
    "--overlay",
    String(o.overlayGiB),
  ];
}

/**
 * Pulls the image new computers start from into the state folder, so no agent's first command waits for it: the first
 * computer in a state folder otherwise spends 8-13 s on the download, and each one after it starts in about 2 s. The
 * pull is a throwaway machine of the computers' own size, since smolvm prepares the image once per disk size: one at
 * its default size would leave the first computer preparing its own. The installer and each refresh run it
 * (trustme/install/computers.ts). Rejects with smolvm's error.
 */
export async function pullImage(
  options: Pick<
    ComputerOptions,
    "smolvm" | "stateDir" | "image" | "cpus" | "memoryMiB" | "storageGiB" | "overlayGiB"
  >,
  timeoutMs = 300_000,
): Promise<void> {
  mkdirSync(join(options.stateDir, "home"), { recursive: true, mode: 0o700 });
  await runSmolvm(options, ["machine", "run", ...machineArgs(options), "--", "true"], timeoutMs);
}

/** The host folders among a machine's `shared_folders` that it may write. */
const writableShares = (shares: readonly unknown[]): string[] =>
  shares.flatMap((share) =>
    isRecord(share) && share.mode !== "ro" && typeof share.host === "string" ? [share.host] : [],
  );

/** Every machine smolvm knows in this state folder. */
export async function listMachines(
  options: Pick<ComputerOptions, "smolvm" | "stateDir">,
): Promise<Machine[]> {
  const parsed: unknown = JSON.parse(await runSmolvm(options, ["machine", "ls", "--json"]));
  if (!Array.isArray(parsed)) return [];
  return parsed.flatMap((entry) =>
    entry && typeof entry.name === "string" && typeof entry.state === "string"
      ? [
          {
            name: entry.name,
            state: entry.state,
            ...(typeof entry.pid === "number" ? { pid: entry.pid } : {}),
            ...(typeof entry.memory_mib === "number" ? { memoryMiB: entry.memory_mib } : {}),
            ...(typeof entry.cpus === "number" ? { cpus: entry.cpus } : {}),
            ...(Array.isArray(entry.shared_folders)
              ? { writable: writableShares(entry.shared_folders) }
              : {}),
          },
        ]
      : [],
  );
}

/** The `machine update` arguments that make `writable` the folders a computer may write; none when they are already. */
function changedShares(machine: Machine, writable: readonly string[]): string[] {
  const now = machine.writable;
  if (!now) return [];
  return [
    ...writable.flatMap((path) => (now.includes(path) ? [] : ["-v", `${path}:${path}`])),
    ...now.flatMap((path) =>
      writable.includes(path) ? [] : ["--remove-volume", `${path}:${path}`],
    ),
  ];
}

const LOG_LIMIT = 1024 * 1024;

/**
 * Appends one dated line to the computers' log (<root>/daemon/computers.log, beside the daemon's own log), keeping the
 * previous megabyte in computers.log.1. OpenCode's service drops a plugin's stderr, so this is where the record lives.
 */
export function fileLog(path: string): (message: string) => void {
  return (message) => {
    try {
      mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
      try {
        if (statSync(path).size > LOG_LIMIT) renameSync(path, `${path}.1`);
      } catch {
        // No log yet.
      }
      appendFileSync(path, `${new Date().toISOString()} ${message}\n`, { mode: 0o600 });
    } catch (error) {
      console.warn(`trustme computers: ${message} (log failed: ${String(error)})`);
    }
  };
}

export class Computers {
  private readonly starting = new Map<string, Promise<void>>();
  /** Start decisions run one at a time, so two agents never both take the last free place. */
  private queue: Promise<unknown> = Promise.resolve();
  /** Whether one may be running: an earlier process may have left some, so the first look for idle ones always runs. */
  private mayRun = true;

  constructor(
    public options: ComputerOptions,
    private readonly log: (message: string) => void,
  ) {
    mkdirSync(join(options.stateDir, "home"), { recursive: true, mode: 0o700 });
    mkdirSync(join(options.stateDir, "busy"), { recursive: true, mode: 0o700 });
  }

  private smolvm(args: string[], timeoutMs = 30_000): Promise<string> {
    return runSmolvm(this.options, args, timeoutMs);
  }

  machines(): Promise<Machine[]> {
    return listMachines(this.options);
  }

  /** The folder where each running command of a computer leaves its process id (the shell runner keeps it). */
  busyDir(agent: AgentFolder): string {
    const dir = join(this.options.stateDir, "busy", machineName(agent.id));
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    return dir;
  }

  /** Records a command starting now, so the computer isn't stopped as idle under it. */
  touch(agent: AgentFolder) {
    const mark = join(this.busyDir(agent), ".last");
    const now = new Date();
    if (existsSync(mark)) utimesSync(mark, now, now);
    else writeFileSync(mark, "");
  }

  lastUse(name: string): number {
    try {
      return statSync(join(this.options.stateDir, "busy", name, ".last")).mtimeMs;
    } catch {
      return 0;
    }
  }

  /** Whether a command still runs in computer `name`: a runner's process id file names a live process. */
  busy(name: string): boolean {
    const dir = join(this.options.stateDir, "busy", name);
    let entries: string[];
    try {
      entries = readdirSync(dir);
    } catch {
      return false;
    }
    for (const entry of entries) {
      if (!/^\d+$/.test(entry)) continue;
      try {
        process.kill(Number(entry), 0);
        return true;
      } catch {
        // The runner was killed before it could clean up.
        try {
          unlinkSync(join(dir, entry));
        } catch {
          // Gone already.
        }
      }
    }
    return false;
  }

  /**
   * The folders of `agent`'s its computer may write, each a plain folder made when missing. `added` are its settings'
   * writableFolders: one that may not be writable, or is a link, is left out and logged.
   */
  private writableFolders(agent: AgentFolder, added: readonly string[]): string[] {
    const plain = (name: string) => {
      const path = join(agent.folder, name);
      try {
        mkdirSync(path, { mode: 0o700 });
      } catch {
        // There already.
      }
      return lstatSync(path).isDirectory() ? path : undefined;
    };
    // A share follows its path when the computer starts, so a link would lead it out of the folder.
    const own = WRITABLE_FOLDERS.map((name) => {
      const path = plain(name);
      if (!path)
        throw new ComputerError(NOT_STARTED, `${join(agent.folder, name)} is not a plain folder`);
      return path;
    });
    const more = added.flatMap((name) => {
      const path = mayBeWritable(name) ? plain(name) : undefined;
      // The name as the disk has it: "tahliller" and "Tahliller" are one folder here and two in Linux.
      if (path) return [realpathSync.native(path)];
      this.logOnce(`${machineName(agent.id)}: ${JSON.stringify(name)} can't be a writable folder`);
      return [];
    });
    return [...new Set([...own, ...more])];
  }

  private readonly logged = new Set<string>();
  /** For what would repeat with every command. */
  private logOnce(message: string) {
    if (this.logged.has(message)) return;
    this.logged.add(message);
    this.log(message);
  }

  private createArgs(agent: AgentFolder, writable: readonly string[]): string[] {
    const o = this.options;
    return [
      "machine",
      "create",
      "--name",
      machineName(agent.id),
      ...machineArgs(o),
      // The folder sits at the same path inside, so paths in commands and in the file tools agree. It is read-only
      // there but for the writable folders, shared over it (policy.ts).
      "-v",
      `${agent.folder}:${agent.folder}:ro`,
      ...writable.flatMap((path) => ["-v", `${path}:${path}`]),
      ...(o.network === "internet" ? ["--block-private"] : []),
    ];
  }

  /**
   * Starts the agent's computer when it isn't running, creating it on first use. `added`: the folders its settings make
   * writable beside files/ and images/. Throws a ComputerError.
   */
  ensureRunning(agent: AgentFolder, added: readonly string[] = []): Promise<void> {
    const name = machineName(agent.id);
    const pending = this.starting.get(name);
    if (pending) return pending;
    const start = this.queue
      .then(() => this.start(agent, added))
      .finally(() => (this.mayRun = true));
    // The caller gets the failure; the queue only keeps starts in order.
    this.queue = start.catch(() => undefined);
    const tracked = start.finally(() => this.starting.delete(name));
    this.starting.set(name, tracked);
    return tracked;
  }

  private async start(agent: AgentFolder, added: readonly string[]) {
    const name = machineName(agent.id);
    const writable = this.writableFolders(agent, added);
    let machines: Machine[];
    try {
      machines = await this.machines();
    } catch (error) {
      throw new ComputerError(NOT_STARTED, String(error));
    }
    const own = machines.find((machine) => machine.name === name);
    const shares = own ? changedShares(own, writable) : [];
    if (own?.state === "running") {
      // Shares change only on a stopped computer; one with a command in flight gets them at its next start.
      if (shares.length === 0 || this.busy(name)) return;
      await this.stop(name);
      own.state = "stopped";
    }
    const running = machines.filter(
      (machine) => machine.state === "running" && machine.name.startsWith("tm-"),
    );
    if (running.length >= this.options.maxRunning) {
      const idle = running
        .filter((machine) => !this.busy(machine.name))
        .toSorted((a, b) => this.lastUse(a.name) - this.lastUse(b.name))[0];
      if (!idle) {
        this.log(`${name}: not started, all ${running.length} running computers are busy`);
        throw new ComputerError(ALL_BUSY, `${running.length} computers running, none idle`);
      }
      this.log(`${idle.name}: stopped to make room for ${name}`);
      await this.stop(idle.name);
    }
    const o = this.options;
    const started = Date.now();
    try {
      if (!own) {
        await this.smolvm(this.createArgs(agent, writable));
        this.log(`${name}: created (${o.cpus} CPUs, ${o.memoryMiB} MiB, ${o.network})`);
      } else {
        // The budget or the agent's writable folders changed since it was made.
        const resized = own.cpus !== o.cpus || own.memoryMiB !== o.memoryMiB;
        const size = resized ? ["--cpus", String(o.cpus), "--mem", String(o.memoryMiB)] : [];
        if (size.length + shares.length > 0)
          await this.smolvm(["machine", "update", "--name", name, ...size, ...shares]);
        if (resized) this.log(`${name}: resized to ${o.cpus} CPUs, ${o.memoryMiB} MiB`);
        if (shares.length > 0)
          this.log(`${name}: writable now: ${writable.map((path) => basename(path)).join(", ")}`);
      }
      await this.smolvm(["machine", "start", "--name", name], o.startTimeoutMs);
    } catch (error) {
      this.log(`${name}: start failed: ${String(error)}`);
      throw new ComputerError(NOT_STARTED, String(error));
    }
    this.log(`${name}: started in ${Date.now() - started} ms`);
  }

  async stop(name: string) {
    try {
      await this.smolvm(["machine", "stop", "--name", name]);
    } catch (error) {
      this.log(`${name}: stop failed: ${String(error)}`);
    }
  }

  /** Stops every computer with no command running whose last command started over idleMs ago. smolvm is asked only while one may run. */
  async stopIdle(now = Date.now()) {
    if (!this.mayRun) return;
    // Before the look, so a computer that starts during it counts.
    this.mayRun = false;
    let machines: Machine[];
    try {
      machines = await this.machines();
    } catch (error) {
      this.mayRun = true;
      this.log(`listing computers failed: ${String(error)}`);
      return;
    }
    for (const machine of machines) {
      if (machine.state !== "running" || !machine.name.startsWith("tm-")) continue;
      this.mayRun = true;
      if (this.starting.has(machine.name) || this.busy(machine.name)) continue;
      if (now - this.lastUse(machine.name) >= this.options.idleMs) {
        this.log(
          `${machine.name}: stopped after ${Math.round(this.options.idleMs / 60_000)} idle minutes`,
        );
        await this.stop(machine.name);
      }
    }
  }
}

/** Stops every running agent computer (the kill switch). Returns false when smolvm couldn't list them. */
export async function stopAllComputers(
  options: Pick<ComputerOptions, "smolvm" | "stateDir">,
  log: (message: string) => void,
  why: string,
): Promise<boolean> {
  let machines: Machine[];
  try {
    machines = await listMachines(options);
  } catch (error) {
    log(`listing computers failed: ${String(error)}`);
    return false;
  }
  for (const machine of machines)
    if (machine.state === "running" && machine.name.startsWith("tm-")) {
      log(`${machine.name}: stopped, ${why}`);
      await runSmolvm(options, ["machine", "stop", "--name", machine.name]).catch(
        (error: unknown) => log(`${machine.name}: stop failed: ${String(error)}`),
      );
    }
  return true;
}

/**
 * Stops and deletes an agent's computer with its disks, and forgets its marks: deleting the agent calls it
 * (trustme/daemon/agent-trash.ts). A computer that never existed is fine. Returns whether one was removed.
 */
export async function removeComputer(
  options: Pick<ComputerOptions, "smolvm" | "stateDir">,
  agentId: string,
  log: (message: string) => void,
): Promise<boolean> {
  const name = machineName(agentId);
  const machines = await listMachines(options);
  const own = machines.find((machine) => machine.name === name);
  if (own) {
    if (own.state === "running") await runSmolvm(options, ["machine", "stop", "--name", name]);
    await runSmolvm(options, ["machine", "delete", "--name", name, "-f"]);
    log(`${name}: deleted with its disks, the agent was deleted`);
  }
  rmSync(join(options.stateDir, "busy", name), { recursive: true, force: true });
  return own !== undefined;
}

/** The host memory (resident set) of a process, in MiB, or undefined when it can't be read. */
export function residentMiB(pid: number): number | undefined {
  try {
    const kib = Number(
      execFileSync("/bin/ps", ["-o", "rss=", "-p", String(pid)], { encoding: "utf8" }).trim(),
    );
    return Number.isFinite(kib) && kib > 0 ? Math.round(kib / 1024) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Removes a link named AGENTS.md or CLAUDE.md in every folder from `target`'s up to the agent's: OpenCode reads those
 * next to a file the agent reads, and a link planted from the computer would bring a host file into the chat.
 */
export function sweepInstructionLinks(target: string, folder: string) {
  let dir = resolve(folder, target);
  // Start at the nearest folder that exists, by its real path.
  for (;;) {
    try {
      const real = realpathSync(dir);
      dir = statSync(real).isDirectory() ? real : dirname(real);
      break;
    } catch {
      if (dirname(dir) === dir) return;
      dir = dirname(dir);
    }
  }
  while (within(folder, dir)) {
    for (const name of ["AGENTS.md", "CLAUDE.md"]) {
      const path = join(dir, name);
      try {
        if (lstatSync(path).isSymbolicLink()) unlinkSync(path);
      } catch {
        // Absent.
      }
    }
    if (dir === folder) break;
    dir = dirname(dir);
  }
}
