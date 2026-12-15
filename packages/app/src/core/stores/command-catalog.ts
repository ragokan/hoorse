// A folder's commands and skills, as `/command` and `$skill` in a reply consult them: `command.list`
// and `skill.list` for one folder, read together; a restart of the folder's coverage reads it again;
// a catalog no view observes is stale, and its next observer reads it again.
import { batch, signal, type Accessor } from "nsh";
import type { OpenCodeApi } from "../api";

/** data/freshness.ts `CATALOG_QUERIES["agent-commands"]`. MCP prompts are commands. */
export const COMMAND_CATALOG_EVENTS: ReadonlySet<string> = new Set([
  "command.updated",
  "skill.updated",
  "config.updated",
  "plugin.updated",
  "mcp.tools.changed",
  "mcp.status.changed",
  "rpc.opencode-improved.mcp.changed",
  "rpc.opencode-improved.config.changed",
]);

export class CommandCatalog {
  private readonly commandsSignal = signal<readonly string[] | undefined>(undefined);
  private readonly skillsSignal = signal<readonly string[] | undefined>(undefined);
  private seq = 0;
  /** Views reading it now (`HostStore.holdCommandCatalog`). */
  holds = 0;
  /** Changed, or unobserved, since its last read: the next holder reads it again. */
  stale = true;

  constructor(
    private readonly api: OpenCodeApi,
    readonly directory: string,
  ) {}

  /** The folder's command names (`undefined` until read). */
  readonly commands: Accessor<readonly string[] | undefined> = () => this.commandsSignal();
  /** The folder's skill ids (`undefined` until read). */
  readonly skills: Accessor<readonly string[] | undefined> = () => this.skillsSignal();

  /**
   * Reads both lists. A newer read wins over one still in flight, so a read that a restart or an event overtook is
   * dropped. A failure keeps what was read before.
   */
  async refresh(): Promise<void> {
    const seq = ++this.seq;
    this.stale = false;
    try {
      const [commands, skills] = await Promise.all([this.api.listCommands(this.directory), this.api.listSkills(this.directory)]);
      if (seq !== this.seq) return;
      batch(() => {
        this.commandsSignal.set(commands.map((command) => command.name));
        this.skillsSignal.set(skills.map((skill) => skill.id));
      });
    } catch {
      if (seq === this.seq) this.stale = true;
    }
  }
}