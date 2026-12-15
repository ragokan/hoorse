// Trustme's agents as `trustme.agents.list` / `trustme.agent.*` return them (INTERFACES.md §3).

export interface AgentIcon {
  override?: string;
  color?: string;
}

export interface AgentView {
  /** The agent's folder on the daemon host. */
  directory: string;
  name: string;
  icon?: AgentIcon;
  private: boolean;
  /** Person ids that may see a private agent. */
  sharedWith: string[];
  /** The agent's main conversation; absent until `trustme.agent.main` creates it. */
  mainSessionId?: string;
}

export interface ShareAgentInput {
  directory: string;
  private: boolean;
  sharedWith: string[];
}

/** Two folders are the same agent: trailing slashes do not tell them apart. */
export function sameDirectory(a: string | undefined, b: string | undefined): boolean {
  if (!a || !b) return false;
  return a.replace(/\/+$/, "") === b.replace(/\/+$/, "");
}

/** The tail of an agent folder, for stable test ids and keys. */
export function agentKey(agent: Pick<AgentView, "directory" | "name">): string {
  const tail = agent.directory.replace(/\/+$/, "").split("/").pop();
  return tail || agent.name;
}

function parseIcon(value: unknown): AgentIcon | undefined {
  if (!value || typeof value !== "object") return undefined;
  const row = value as Record<string, unknown>;
  const icon: AgentIcon = {};
  if (typeof row.override === "string" && row.override) icon.override = row.override;
  if (typeof row.color === "string" && row.color) icon.color = row.color;
  return icon.override || icon.color ? icon : undefined;
}

/** One agent from a list reply, or undefined when the row is malformed. */
export function parseAgentView(value: unknown): AgentView | undefined {
  if (!value || typeof value !== "object") return undefined;
  const row = value as Record<string, unknown>;
  if (typeof row.directory !== "string" || !row.directory || typeof row.name !== "string" || !row.name) return undefined;
  const icon = parseIcon(row.icon);
  const mainSessionId = typeof row.mainSessionId === "string" && row.mainSessionId ? row.mainSessionId : undefined;
  return {
    directory: row.directory,
    name: row.name,
    ...(icon ? { icon } : {}),
    private: row.private === true,
    sharedWith: Array.isArray(row.sharedWith) ? row.sharedWith.filter((id): id is string => typeof id === "string" && id.length > 0) : [],
    ...(mainSessionId ? { mainSessionId } : {}),
  };
}
