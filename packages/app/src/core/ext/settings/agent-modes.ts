const MODES = new Set(["build", "plan"]);

/**
 * Modes are OpenCode's built-in primary agents, build and plan. `mode: primary` does not mark one:
 * in 2.2.6 an Agent defined in config without a mode is primary too.
 */
export function isModeAgent(agent: { id: string; mode?: string }) {
  return MODES.has(agent.id) && agent.mode !== "subagent";
}
