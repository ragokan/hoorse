// An agent's Dashboard cards (docs/trustme.md#dashboard-cards): one JSON file in its folder, written by the agent's
// `dashboard_card_set` tool and by the daemon when a person removes, resizes or moves a card. Every write is a whole-file
// rename, so a reader never sees half a file.
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  CARDS_FILE,
  MAX_CARDS_PER_AGENT,
  readCards,
  type CardSize,
  type DashboardCard,
} from "../../../../packages/protocol/src/trustme/cards";

const path = (directory: string) => join(directory, CARDS_FILE);

/** The agent's cards in order; none when the file is missing or damaged. */
export async function loadCards(directory: string): Promise<DashboardCard[]> {
  try {
    return readCards(JSON.parse(await readFile(path(directory), "utf8")));
  } catch {
    return [];
  }
}

async function saveCards(directory: string, cards: readonly DashboardCard[]): Promise<void> {
  await mkdir(directory, { recursive: true });
  const temporary = `${path(directory)}.${process.pid}.tmp`;
  await writeFile(temporary, JSON.stringify({ cards }, null, 2) + "\n");
  await rename(temporary, path(directory));
}

/** Sets a card: the same id is replaced where it stands, a new one goes last. */
export async function setCard(directory: string, card: DashboardCard): Promise<void> {
  const cards = await loadCards(directory);
  const at = cards.findIndex((entry) => entry.id === card.id);
  if (at >= 0) cards[at] = card;
  else if (cards.length >= MAX_CARDS_PER_AGENT)
    throw new Error(
      `An agent keeps at most ${MAX_CARDS_PER_AGENT} cards: remove one with dashboard_card_remove first.`,
    );
  else cards.push(card);
  await saveCards(directory, cards);
}

/** Removes a card; false when there was none with that id. */
export async function removeCard(directory: string, id: string): Promise<boolean> {
  const cards = await loadCards(directory);
  const kept = cards.filter((card) => card.id !== id);
  if (kept.length === cards.length) return false;
  await saveCards(directory, kept);
  return true;
}

/** Gives a card another size; false when there was none with that id. */
export async function resizeCard(directory: string, id: string, size: CardSize): Promise<boolean> {
  const cards = await loadCards(directory);
  const card = cards.find((entry) => entry.id === id);
  if (!card) return false;
  card.size = size;
  await saveCards(directory, cards);
  return true;
}

/** Swaps a card with its neighbour; false when there is no such card or no neighbour that way. */
export async function moveCard(
  directory: string,
  id: string,
  direction: "earlier" | "later",
): Promise<boolean> {
  const cards = await loadCards(directory);
  const from = cards.findIndex((entry) => entry.id === id);
  const to = direction === "earlier" ? from - 1 : from + 1;
  if (from < 0 || to < 0 || to >= cards.length) return false;
  [cards[from], cards[to]] = [cards[to]!, cards[from]!];
  await saveCards(directory, cards);
  return true;
}
