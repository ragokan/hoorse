// Per-host Dashboard cards: one retained read of `trustme.cards.list`, refreshed when a person edits a card
// (`trustme.cards.changed`) and whenever an agent's activity changes (a turn that ends is when an agent has set its cards).
import type { HostStore, OpenCodeApi } from "../../../core";
import { ExtResource, HostResources, perHost } from "../../../core/ext";
import { AGENTS_CHANGED_EVENT } from "../../agents/store";
import { cardKey, neighbour, parseCardRows, type CardSize, type CardView } from "./model";

export const CARDS_CHANGED_EVENT = "trustme.cards.changed";

async function rpc(api: OpenCodeApi, method: string, input: unknown, signal?: AbortSignal): Promise<unknown> {
  const reply = await api.rpc<unknown>(method, input, undefined, signal);
  return reply && typeof reply === "object" && "payload" in reply ? (reply as { payload: unknown }).payload : reply;
}

export class TrustmeCardsStore {
  private readonly resource: ExtResource<CardView[]>;
  private readonly binding: HostResources;

  constructor(readonly host: HostStore) {
    this.resource = new ExtResource<CardView[]>("trustme-cards", async (signal) => parseCardRows(await rpc(host.api, "trustme.cards.list", {}, signal)));
    this.binding = new HostResources(host, [this.resource], { events: new Set([CARDS_CHANGED_EVENT, AGENTS_CHANGED_EVENT]) });
  }

  readonly data = () => this.resource.data();

  retain(): () => void {
    return this.binding.retain();
  }

  refresh(): Promise<void> {
    return this.resource.refresh();
  }

  /** Shows the change at once, asks the daemon, and reads the list again when it refuses. */
  private async edit(change: (cards: CardView[]) => CardView[], input: Record<string, unknown>): Promise<void> {
    this.resource.patch(change);
    try {
      await rpc(this.host.api, "trustme.cards.edit", input);
    } catch (error) {
      void this.resource.refresh();
      throw error;
    }
  }

  remove(card: CardView): Promise<void> {
    return this.edit((cards) => cards.filter((entry) => cardKey(entry) !== cardKey(card)), { op: "remove", directory: card.directory, id: card.id });
  }

  resize(card: CardView, size: CardSize): Promise<void> {
    return this.edit((cards) => cards.map((entry) => (cardKey(entry) === cardKey(card) ? { ...entry, size } : entry)), { op: "size", directory: card.directory, id: card.id, size });
  }

  /** Swaps with the neighbour among the agent's cards; nothing when there is none that way. */
  move(card: CardView, direction: "earlier" | "later"): Promise<void> {
    const other = neighbour(this.data() ?? [], card, direction);
    if (!other) return Promise.resolve();
    return this.edit(
      (cards) =>
        cards.map((entry) => (cardKey(entry) === cardKey(card) ? other : cardKey(entry) === cardKey(other) ? card : entry)),
      { op: "move", directory: card.directory, id: card.id, direction },
    );
  }
}

/** One store per host store. */
export const trustmeCards = perHost((host: HostStore) => new TrustmeCardsStore(host));
