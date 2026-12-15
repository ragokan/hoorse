// The folder's commands and skills over Core's HostStore (opencode/native-reads.ts), as the composer's `/` and `$`
// lists read them: one catalog each.
import type { HostStore } from "../../core";
import type { CommandEntry } from "./logic/autocomplete";

/** A skill as the `$` list ranks it (`skill.list`). */
export interface SkillEntry {
  id: string;
  name: string;
  description?: string;
}

/** The `/` list's native rows (`command.list`). */
export async function listCommandEntries(host: HostStore, directory: string, signal?: AbortSignal): Promise<CommandEntry[]> {
  const commands = await host.listCommands(directory, signal);
  return commands.map((entry) => ({ name: entry.name, description: entry.description }));
}

/** The `$` list's rows (`skill.list`). */
export async function listSkillEntries(host: HostStore, directory: string, signal?: AbortSignal): Promise<SkillEntry[]> {
  const skills = await host.listSkills(directory, signal);
  return skills.map((skill) => ({ id: skill.id, name: skill.name, ...(skill.description !== undefined ? { description: skill.description } : {}) }));
}