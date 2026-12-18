// The Dashboard's cards (docs/trustme.md#dashboard-cards): each visible agent's `dashboard-cards.json`, and the three
// edits a person makes to them. The cards belong to the agent, so an edit is the agent's file's: whoever sees the agent
// sees it too.
import {
  CARD_SIZES,
  type CardSize,
  type DashboardCard,
} from "../../packages/protocol/src/trustme/cards";
import { loadCards, moveCard, removeCard, resizeCard } from "../opencode-plugin/src/cards/store";
import { AgentError } from "./agents";

export interface CardRow extends DashboardCard {
  /** The agent's folder. */
  directory: string;
}

const record = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

export class Cards {
  constructor(private readonly changed: () => void) {}

  /** The cards of the given agent folders, agent by agent in the order given, each agent's in its own order. */
  async list(directories: readonly string[]): Promise<{ cards: CardRow[] }> {
    const perAgent = await Promise.all(
      directories.map(async (directory) =>
        (await loadCards(directory)).map((card) => Object.assign(card, { directory })),
      ),
    );
    return { cards: perAgent.flat() };
  }

  /** remove, size (to `size`) or move (`earlier` or `later` among that agent's cards) one card of a visible agent. */
  async edit(visible: ReadonlySet<string>, input: unknown): Promise<{ ok: true }> {
    const value = record(input);
    const directory = value.directory;
    if (typeof directory !== "string" || !visible.has(directory))
      throw new AgentError("No such agent");
    const id = typeof value.id === "string" ? value.id : "";
    let done: boolean;
    switch (value.op) {
      case "remove":
        done = await removeCard(directory, id);
        break;
      case "size":
        if (!CARD_SIZES.includes(value.size as CardSize))
          throw new AgentError(`size must be one of ${CARD_SIZES.join(", ")}`);
        done = await resizeCard(directory, id, value.size as CardSize);
        break;
      case "move":
        if (value.direction !== "earlier" && value.direction !== "later")
          throw new AgentError("direction must be earlier or later");
        done = await moveCard(directory, id, value.direction);
        break;
      default:
        throw new AgentError("op must be remove, size or move");
    }
    if (!done) throw new AgentError("No such card");
    this.changed();
    return { ok: true };
  }
}
