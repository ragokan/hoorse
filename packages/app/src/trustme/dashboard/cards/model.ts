// The Dashboard's cards as the app holds them: what the daemon lists (trustme.cards.list), in the order they are drawn.
import { isRecord } from "@hoorse/protocol/guards";
import { CARD_SIZES, readCards, type CardSize, type DashboardCard } from "@hoorse/protocol/trustme/cards";
import { sameDirectory, type AgentView } from "../../agents/types";

export type { CardSize };

export interface CardView extends DashboardCard {
  /** The agent whose card it is. */
  directory: string;
}

export const cardKey = (card: Pick<CardView, "directory" | "id">) => card.directory + "|" + card.id;

/** One row of the list: the card with its agent's folder. */
export function parseCardRow(row: unknown): CardView | undefined {
  const card = readCards({ cards: [row] })[0];
  return card && isRecord(row) && typeof row.directory === "string" && row.directory ? { ...card, directory: row.directory } : undefined;
}

/** Drawn agent by agent in the agents' order, each agent's cards in its own; a card of an agent that isn't listed is left out. */
export function orderCards(cards: readonly CardView[], agents: readonly AgentView[]): CardView[] {
  return agents.flatMap((agent) => cards.filter((card) => sameDirectory(card.directory, agent.directory)));
}

/** The size a press on the size button gives: small, wide, large, small again. */
export function nextSize(size: CardSize): CardSize {
  return CARD_SIZES[(CARD_SIZES.indexOf(size) + 1) % CARD_SIZES.length]!;
}

/** The card next to this one among the same agent's, or undefined at the edge (the daemon swaps only within an agent). */
export function neighbour(cards: readonly CardView[], card: CardView, direction: "earlier" | "later"): CardView | undefined {
  const own = cards.filter((entry) => sameDirectory(entry.directory, card.directory));
  const at = own.findIndex((entry) => entry.id === card.id);
  return own[at + (direction === "earlier" ? -1 : 1)];
}
