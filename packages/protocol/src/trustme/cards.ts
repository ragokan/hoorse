// The Dashboard's cards (docs/trustme.md#dashboard-cards): small live tiles an agent keeps on the home screen, such as a
// count, a chart or a note. A card's body is a GenUI component's props (Stat, Chart, Markdown), checked against the same
// catalog, so what a card can show is what a spec can. Pure, so the OpenCode plugin (which imports no runtime
// dependencies), the daemon and the app share it.
import { validateGenuiSpec } from "./genui-core.js";

export const CARD_KINDS = ["number", "chart", "note"] as const;
export type CardKind = (typeof CARD_KINDS)[number];
/** Tracks wide on the grid: small 1, wide 2, large the whole row. */
export const CARD_SIZES = ["small", "wide", "large"] as const;
export type CardSize = (typeof CARD_SIZES)[number];

/** The file an agent's cards are kept in, in its folder. */
export const CARDS_FILE = "dashboard-cards.json";
export const MAX_CARDS_PER_AGENT = 12;
export const MAX_CARD_TITLE = 80;
export const MAX_CARD_NOTE = 2_000;
const MAX_CARD_BYTES = 16_000;
const CARD_ID = /^[a-z0-9][a-z0-9-]{0,39}$/;

export interface DashboardCard {
  /** A short stable name the agent picks, such as `unread-mail`: setting the same id again replaces the card. */
  id: string;
  kind: CardKind;
  title: string;
  size: CardSize;
  /** A number card's Stat props, a chart card's Chart props, a note card's Markdown props (`{ value }`). */
  props: Record<string, unknown>;
  /** When the agent last set it (ms). */
  updatedAt: number;
}

const COMPONENT: Record<CardKind, string> = { number: "Stat", chart: "Chart", note: "Markdown" };
const DEFAULT_SIZE: Record<CardKind, CardSize> = { number: "small", chart: "wide", note: "wide" };

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);
const isKind = (value: unknown): value is CardKind => CARD_KINDS.some((kind) => kind === value);
const isSize = (value: unknown): value is CardSize => CARD_SIZES.some((size) => size === value);

/** The component props a card's input stands for: `value` and the rest for a number, `chart` for a chart, `text` for a note. */
function bodyOf(
  kind: CardKind,
  title: string,
  input: Record<string, unknown>,
): Record<string, unknown> | string {
  if (kind === "number") {
    const props: Record<string, unknown> = { label: title };
    for (const key of ["value", "delta", "trend", "upIsGood", "caption", "spark", "progress"])
      if (input[key] !== undefined) props[key] = input[key];
    return props;
  }
  if (kind === "chart")
    return isRecord(input.chart)
      ? input.chart
      : "A chart card needs chart: the Chart component's props.";
  const text = input.text;
  if (typeof text !== "string" || text.trim() === "") return "A note card needs text.";
  return text.length > MAX_CARD_NOTE
    ? `A note is at most ${MAX_CARD_NOTE} characters.`
    : { value: text };
}

/** A card from an agent's input, or what to fix; `now` is its updatedAt. */
export function parseCardInput(
  input: unknown,
  now: number,
): { card: DashboardCard } | { error: string } {
  if (!isRecord(input)) return { error: "Give the card's fields." };
  const id = input.id;
  if (typeof id !== "string" || !CARD_ID.test(id))
    return {
      error:
        "id must be a short lower-case name of letters, digits and dashes, such as unread-mail.",
    };
  if (!isKind(input.kind)) return { error: `kind must be one of ${CARD_KINDS.join(", ")}.` };
  const kind = input.kind;
  const title = typeof input.title === "string" ? input.title.trim() : "";
  if (title === "" || title.length > MAX_CARD_TITLE)
    return { error: `title is 1 to ${MAX_CARD_TITLE} characters.` };
  if (input.size !== undefined && !isSize(input.size))
    return { error: `size must be one of ${CARD_SIZES.join(", ")}.` };
  const body = bodyOf(kind, title, input);
  if (typeof body === "string") return { error: body };
  const issues = validateGenuiSpec({
    root: "a",
    elements: { a: { type: COMPONENT[kind], props: body } },
  });
  if (issues.length > 0) return { error: issues.join("; ") };
  if (JSON.stringify(body).length > MAX_CARD_BYTES) return { error: "That card is too large." };
  return {
    card: { id, kind, title, size: input.size ?? DEFAULT_SIZE[kind], props: body, updatedAt: now },
  };
}

/** The cards in a file's parsed JSON: the well-formed ones, in order (a damaged entry is skipped, not a damaged file). */
export function readCards(parsed: unknown): DashboardCard[] {
  const list = isRecord(parsed) && Array.isArray(parsed.cards) ? parsed.cards : [];
  const cards: DashboardCard[] = [];
  for (const value of list) {
    if (!isRecord(value)) continue;
    const { id, kind, title, size, props, updatedAt } = value;
    if (
      typeof id !== "string" ||
      !CARD_ID.test(id) ||
      !isKind(kind) ||
      typeof title !== "string" ||
      !isSize(size)
    )
      continue;
    if (!isRecord(props) || typeof updatedAt !== "number" || cards.some((card) => card.id === id))
      continue;
    cards.push({ id, kind, title, size, props, updatedAt });
  }
  return cards.slice(0, MAX_CARDS_PER_AGENT);
}
