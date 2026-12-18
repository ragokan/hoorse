// The agents' computers' one setting file, <root>/computers.json (docs/trustme.md#agent-computers): whether they are on,
// the smolvm command, and the budget. The plugin reads it again whenever it changes, so turning computers off (the kill
// switch) or raising the budget needs no restart. Off, missing or broken, it leaves every agent without a shell: a
// command never runs on the host.
//
//   { "enabled": true, "smolvm": "/Users/<user>/.local/share/trustme-smolvm/smolvm-1.41.4-darwin-arm64/smolvm",
//     "maxRunning": 3, "memoryMiB": 768, "cpus": 2, "idleMinutes": 10 }
import { existsSync, readFileSync, statSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { COMPUTER_DEFAULTS, type ComputerOptions, fileLog, removeComputer } from "./computer";

export const COMPUTERS_FILE = "computers.json";

export type ComputersSetting =
  | { readonly on: true; readonly options: ComputerOptions }
  /** `smolvm` is kept when it names a command, so the computers that still run can be stopped. */
  | {
      readonly on: false;
      readonly reason: string;
      readonly options?: Pick<ComputerOptions, "smolvm" | "stateDir">;
    };

const positive = (value: unknown, fallback: number) =>
  typeof value === "number" && Number.isFinite(value) && value > 0 ? value : fallback;

/** The setting in `text` (computers.json's contents) for the instance at `root`. */
export function parseComputers(text: string, root: string): ComputersSetting {
  const stateDir = join(root, "computers");
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { on: false, reason: `${COMPUTERS_FILE} is not valid JSON` };
  }
  if (raw === null || typeof raw !== "object" || Array.isArray(raw))
    return { on: false, reason: `${COMPUTERS_FILE} is not an object` };
  const value = raw as Record<string, unknown>;
  const smolvm =
    typeof value.smolvm === "string" && isAbsolute(value.smolvm) ? value.smolvm : undefined;
  const known = smolvm ? { options: { smolvm, stateDir } } : {};
  if (value.enabled !== true)
    return { on: false, reason: "turned off in computers.json", ...known };
  if (!smolvm) return { on: false, reason: "computers.json names no absolute smolvm path" };
  if (!existsSync(smolvm)) return { on: false, reason: `smolvm is missing at ${smolvm}`, ...known };
  const d = COMPUTER_DEFAULTS;
  return {
    on: true,
    options: {
      smolvm,
      stateDir,
      image: typeof value.image === "string" && value.image ? value.image : d.image,
      cpus: positive(value.cpus, d.cpus),
      memoryMiB: positive(value.memoryMiB, d.memoryMiB),
      storageGiB: positive(value.storageGiB, d.storageGiB),
      overlayGiB: positive(value.overlayGiB, d.overlayGiB),
      network: value.network === "none" ? "none" : d.network,
      idleMs: positive(value.idleMinutes, d.idleMs / 60_000) * 60_000,
      maxRunning: positive(value.maxRunning, d.maxRunning),
      startTimeoutMs: positive(value.startTimeoutSeconds, d.startTimeoutMs / 1000) * 1000,
    },
  };
}

const cache = new Map<string, { stamp: string; setting: ComputersSetting }>();

/** The current setting for `root`, read again only when the file changes. */
export function readComputers(root: string): ComputersSetting {
  const path = join(root, COMPUTERS_FILE);
  let stamp: string;
  try {
    const info = statSync(path);
    stamp = `${info.mtimeMs}:${info.size}:${info.ino}`;
  } catch {
    return { on: false, reason: `no ${COMPUTERS_FILE}` };
  }
  const known = cache.get(path);
  if (known?.stamp === stamp) return known.setting;
  let setting: ComputersSetting;
  try {
    setting = parseComputers(readFileSync(path, "utf8"), root);
  } catch (error) {
    setting = { on: false, reason: `${COMPUTERS_FILE} can't be read: ${String(error)}` };
  }
  cache.set(path, { stamp, setting });
  return setting;
}

/** Where the computers' log is: beside the Trustme daemon's own log. */
export const computersLogPath = (root: string) => join(root, "daemon", "computers.log");
/**
 * Deletes an agent's computer and its disks when the agent is deleted (trustme/daemon/agent-trash.ts). Works with
 * computers off too, as long as computers.json still names smolvm. Throws when smolvm fails.
 */
export async function removeAgentComputer(root: string, agentId: string): Promise<boolean> {
  const setting = readComputers(root);
  const options = setting.options;
  if (!options || !existsSync(options.smolvm)) return false;
  return removeComputer(options, agentId, fileLog(computersLogPath(root)));
}
