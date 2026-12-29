// Agents run in their own computer (docs/trustme.md#agent-computers): every shell an agent's folder starts runs in that
// agent's smolvm microVM, which sees only the folder (writable only in files/, images/ and the folders its settings
// add) and the public internet;
// the file tools stay on the host but are held to the folder, links followed; host fetches are held to the public
// internet, each address pinned; tools that would reach past the folder are refused. Computers are on only while
// <root>/computers.json says so (config.ts); off, the shell is denied for every agent, and never runs on the host.
import { fileURLToPath } from "node:url";
import type { Plugin } from "@opencode/plugin";
import { isRecord } from "../record";
import { readAgentSettings } from "../settings/agents";
import {
  ComputerError,
  Computers,
  fileLog,
  NOT_STARTED,
  smolvmEnvironment,
  stopAllComputers,
  sweepInstructionLinks,
} from "./computer";
import { computersLogPath, type ComputersSetting, readComputers } from "./config";
import type { Resolve } from "./network";
import { agentFolderOf, machineName, staysInside } from "./policy";
import { OUTSIDE_FOLDER, refusal } from "./tools";
import { webfetchTool } from "./webfetch";

/** The shell OpenCode runs instead of zsh for an agent's commands. */
export const COMPUTER_SHELL = fileURLToPath(new URL("../../bin/computer-shell", import.meta.url));

export const NO_COMPUTER =
  "Commands run only in an agent's own computer, and this chat isn't in an agent's folder.";
export const COMPUTERS_OFF =
  "Commands are turned off for agents right now, so the command didn't run.";

/** The computers of one instance root, shared by every agent folder OpenCode loads in this process. */
class Fleet {
  computers: Computers | undefined;
  private reaper: ReturnType<typeof setInterval> | undefined;
  private wasOn = false;
  /** Whether the computers were all stopped since they were last turned off. */
  private stoppedAll = false;
  users = 0;

  constructor(
    readonly root: string,
    readonly log: (message: string) => void,
  ) {}

  /** The current setting, with the registry following it. */
  setting(): ComputersSetting {
    const setting = readComputers(this.root);
    if (setting.on) {
      if (this.computers) this.computers.options = setting.options;
      else this.computers = new Computers(setting.options, this.log);
      if (!this.wasOn)
        this.log(
          `computers on: ${setting.options.maxRunning} at once, ${setting.options.memoryMiB} MiB, ${setting.options.cpus} CPUs`,
        );
    } else if (this.wasOn) this.log(`computers off: ${setting.reason}`);
    this.wasOn = setting.on;
    return setting;
  }

  /** Once a minute: stop idle computers, or every computer once they were turned off. */
  async tick() {
    const setting = this.setting();
    if (setting.on) {
      this.stoppedAll = false;
      return this.computers!.stopIdle();
    }
    const options = setting.options ?? this.computers?.options;
    if (!options || this.stoppedAll) return;
    this.stoppedAll = await stopAllComputers(options, this.log, "computers are off");
  }

  watch(everyMs = 60_000) {
    if (this.reaper) return;
    this.reaper = setInterval(() => void this.tick(), everyMs);
    this.reaper.unref?.();
  }

  close() {
    if (this.reaper) clearInterval(this.reaper);
    this.reaper = undefined;
  }
}

// OpenCode loads the plugin once per folder it opens, so the fleets live on globalThis: one watch, one start queue
// and one log per process, whichever copy asks.
const fleetsKey = Symbol.for("trustme.sandbox.fleets.v1");
const globals = globalThis as typeof globalThis & { [fleetsKey]?: Map<string, Fleet> };
const fleets = (globals[fleetsKey] ??= new Map());

function fleetFor(root: string, log?: (message: string) => void): Fleet {
  let fleet = fleets.get(root);
  if (!fleet) {
    fleet = new Fleet(root, log ?? fileLog(computersLogPath(root)));
    fleets.set(root, fleet);
  }
  return fleet;
}

export interface SandboxOptions {
  /** The Trustme instance root: computers.json, the computers' state and the log are there. */
  readonly root: string;
  /** Where agent folders live (default <root>/agents). */
  readonly agentsDir: string;
  /** trustme-agents.json, for each agent's writableFolders; without it a computer writes only files/ and images/. */
  readonly settingsFile?: string | undefined;
}

export interface SandboxDeps {
  log?: (message: string) => void;
  resolveHost?: Resolve;
  /** How often idle computers are looked for; 0 turns the watch off (tests). */
  watchMs?: number;
}

export async function registerSandbox(
  ctx: Pick<Plugin.Context, "location" | "shell" | "tool" | "permission">,
  options: SandboxOptions,
  deps: SandboxDeps = {},
): Promise<() => Promise<void>> {
  const agent = agentFolderOf(ctx.location.directory, options.agentsDir);
  const fleet = fleetFor(options.root, deps.log);
  fleet.users++;
  if (deps.watchMs !== 0) fleet.watch(deps.watchMs);
  const { resolveHost } = deps;

  const shell = await ctx.shell.hook("create.before", async (invocation) => {
    const term = invocation.env.TERM ?? "dumb";
    invocation.shell = COMPUTER_SHELL;
    const refuse = (message: string) => {
      invocation.env = { PATH: "/usr/bin:/bin", TERM: term, TRUSTME_COMPUTER_REFUSE: message };
    };
    if (!agent) return refuse(NO_COMPUTER);
    const setting = fleet.setting();
    if (!setting.on) return refuse(COMPUTERS_OFF);
    if (!staysInside(invocation.cwd, agent.folder)) return refuse(OUTSIDE_FOLDER);
    const computers = fleet.computers!;
    try {
      computers.touch(agent);
      // Read per command, so a folder added to the agent's settings needs no restart.
      const { writableFolders = [] } = options.settingsFile
        ? await readAgentSettings({ settingsFile: options.settingsFile }, agent.folder)
        : {};
      await computers.ensureRunning(agent, writableFolders);
      computers.touch(agent);
    } catch (error) {
      if (!(error instanceof ComputerError))
        fleet.log(`${machineName(agent.id)}: ${String(error)}`);
      return refuse(error instanceof ComputerError ? error.plain : NOT_STARTED);
    }
    invocation.env = {
      ...smolvmEnvironment(setting.options),
      TERM: term,
      TRUSTME_COMPUTER_SMOLVM: setting.options.smolvm,
      TRUSTME_COMPUTER_NAME: machineName(agent.id),
      TRUSTME_COMPUTER_BUSY: computers.busyDir(agent),
    };
  });

  const tool = await ctx.tool.hook("execute.before", async (event) => {
    // Outside an agent's folder nothing names a folder the paths could be held to.
    const folder = agent?.folder ?? "/nonexistent-trustme-folder";
    const why = await refusal(event.tool, event.input, folder, resolveHost);
    if (why) throw new Error(why);
    const input = event.input;
    if (agent && event.tool === "read" && isRecord(input) && typeof input.path === "string")
      sweepInstructionLinks(input.path, agent.folder);
  });

  const permission = await ctx.permission.hook("evaluate", async (event) => {
    // The shell exists only in an agent's computer: outside an agent's folder, or with computers off, it is denied.
    if (event.effect === "deny" || event.action !== "shell") return;
    if (!agent) {
      event.effect = "deny";
      event.message = NO_COMPUTER;
    } else if (!fleet.setting().on) {
      event.effect = "deny";
      event.message = COMPUTERS_OFF;
    }
  });

  const webfetch = await ctx.tool.transform((editor) => {
    editor.add(webfetchTool(ctx, resolveHost ? { resolveHost } : {}));
  });

  return async () => {
    await shell.dispose().catch(() => null);
    await tool.dispose().catch(() => null);
    await permission.dispose().catch(() => null);
    await webfetch.dispose().catch(() => null);
    if (--fleet.users === 0) {
      fleet.close();
      fleets.delete(options.root);
    }
  };
}
