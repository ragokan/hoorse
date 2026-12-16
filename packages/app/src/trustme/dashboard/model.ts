// Plain derivations for the Dashboard's agents: each agent's state (the status bucket its row shows) and the grid's order.
import { compareText } from "../../core/collate";
import type { StatusBucket } from "../../ui";
import type { DashboardAgent } from "./agents";

/** Needs you, Ready to review, In progress, Available: the order the sidebar groups agents in. */
const STATE_ORDER: readonly StatusBucket[] = ["needs_input", "attention", "running", "idle"];

/** The state an agent's row shows: an open approval or question first, then a finished reply, then a running turn. */
export function agentState(agent: DashboardAgent): StatusBucket {
  if (agent.activity.needsYou > 0) return "needs_input";
  if (agent.activity.unread > 0) return "attention";
  if (agent.activity.running) return "running";
  return "idle";
}

/** Agents by state (Needs you first), then by name. */
export function sortAgents(agents: readonly DashboardAgent[]): DashboardAgent[] {
  const rank = (agent: DashboardAgent) => STATE_ORDER.indexOf(agentState(agent));
  return [...agents].sort((a, b) => rank(a) - rank(b) || compareText(a.name, b.name));
}

/** The last message's text as the card shows it: one line of plain text. */
export function previewText(agent: DashboardAgent): string | undefined {
  const text = agent.activity.lastMessage?.text.replace(/\s+/g, " ").trim();
  return text ? text : undefined;
}
