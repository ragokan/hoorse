// Plain derivations for the Dashboard's agents: the grid's order, the badge's count and a card's preview.
import { compareText } from "../../core/collate";
import type { StatusBucket } from "../../ui";
import type { AgentView } from "../agents/types";

/** Needs you, Ready to review, In progress, Available: the order the sidebar groups agents in. A state not listed is Available. */
const STATE_ORDER: readonly StatusBucket[] = ["needs_input", "failed", "usage_limited", "attention", "running", "waiting"];

/** What waits on the person across their agents: the sum of what each card counts as needing them (the badge). */
export function needsYouTotal(agents: readonly AgentView[]): number {
  return agents.reduce((sum, agent) => sum + agent.activity.needsYou, 0);
}

/** Agents by the state each shows (Needs you first), then by name. */
export function sortAgents(agents: readonly AgentView[], state: (agent: AgentView) => StatusBucket): AgentView[] {
  const rank = (agent: AgentView) => (STATE_ORDER.indexOf(state(agent)) + STATE_ORDER.length + 1) % (STATE_ORDER.length + 1);
  return [...agents].sort((a, b) => rank(a) - rank(b) || compareText(a.name, b.name));
}

/** The last message's text as the card shows it: one line of plain text. */
export function previewText(agent: AgentView): string | undefined {
  const text = agent.activity.lastMessage?.text.replace(/\s+/g, " ").trim();
  return text ? text : undefined;
}
