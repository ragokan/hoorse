// dashboard_card_set and dashboard_card_remove (docs/trustme.md#dashboard-cards): the agent keeps small live tiles on the
// household's Dashboard, such as a count, a chart or a note. They work only in an agent's folder; the agent refreshes
// its own cards (in a chat, or from a schedule it was given), and a card shows when it was last set.
import type { Plugin } from "@opencode/plugin";
import type { Info } from "@opencode/plugin/promise/tool";
import {
  CARD_KINDS,
  CARD_SIZES,
  MAX_CARD_NOTE,
  MAX_CARD_TITLE,
  MAX_CARDS_PER_AGENT,
  parseCardInput,
} from "../../../../packages/protocol/src/trustme/cards";
import { isAgentFolder } from "../settings/agents";
import type { TrustmeToolsOptions } from "../settings/options";
import { removeCard, setCard } from "./store";

const reply = (text: string) => ({ content: [{ type: "text" as const, text }] });

const object = (properties: Record<string, unknown>, required: string[]) =>
  ({
    type: "object",
    properties,
    required,
    additionalProperties: false,
  }) as unknown as Info["input"];

export function createCardTools(ctx: Plugin.Context, options: TrustmeToolsOptions): Info[] {
  const directory = ctx.location.directory;
  const agentOnly = async () => {
    if (!(await isAgentFolder(options, directory)))
      throw new Error("Dashboard cards work only in an agent's own folder.");
  };
  const id = {
    type: "string",
    minLength: 1,
    maxLength: 40,
    description:
      "A short stable name of lower-case letters, digits and dashes, such as unread-mail.",
  };

  const set: Info = {
    name: "dashboard_card_set",
    description:
      "Put a small live tile on the household's Dashboard, or update it: the same id replaces the card. Use it for a figure, a chart or a note worth seeing without opening a chat (unread mail, this month's spending, today's plan), and refresh it when the facts change. Kinds: number (give value; optional delta, trend, upIsGood, caption, spark, progress, as for the Stat component), chart (give chart: the Chart component's props), note (give text, Markdown). At most " +
      MAX_CARDS_PER_AGENT +
      " cards per agent; keep each one small and true.",
    input: object(
      {
        id,
        kind: { type: "string", enum: [...CARD_KINDS], description: "What the card shows." },
        title: {
          type: "string",
          minLength: 1,
          maxLength: MAX_CARD_TITLE,
          description: "The card's heading (a number card's label).",
        },
        size: {
          type: "string",
          enum: [...CARD_SIZES],
          description: "Tracks wide: small 1, wide 2, large the whole row. Defaults by kind.",
        },
        value: { type: ["string", "number"], description: "number: the figure." },
        delta: { type: "string", description: 'number: the change, such as "+4%".' },
        trend: {
          type: "string",
          enum: ["up", "down", "flat"],
          description: "number: the change's direction.",
        },
        upIsGood: { type: "boolean", description: "number: whether up is good (default true)." },
        caption: { type: "string", description: "number: a line of context under the figure." },
        spark: {
          type: "array",
          items: { type: "number" },
          description: "number: a trend line's values.",
        },
        progress: {
          type: "number",
          minimum: 0,
          maximum: 100,
          description: "number: a progress bar, 0 to 100.",
        },
        chart: {
          type: "object",
          description: "chart: the Chart component's props (variant, data, ...).",
        },
        text: { type: "string", maxLength: MAX_CARD_NOTE, description: "note: the Markdown text." },
      },
      ["id", "kind", "title"],
    ),
    async execute(input: unknown) {
      await agentOnly();
      const parsed = parseCardInput(input, Date.now());
      if ("error" in parsed) throw new Error("Fix the input and call again: " + parsed.error);
      await setCard(directory, parsed.card);
      return reply(`Card ${parsed.card.id} is on the Dashboard.`);
    },
  };

  const remove: Info = {
    name: "dashboard_card_remove",
    description:
      "Take one of this agent's cards off the Dashboard, when it is no longer true or useful.",
    input: object({ id }, ["id"]),
    async execute(input: unknown) {
      await agentOnly();
      const wanted =
        typeof (input as { id?: unknown })?.id === "string" ? (input as { id: string }).id : "";
      return reply((await removeCard(directory, wanted)) ? "Removed." : "No card has that id.");
    },
  };

  return [set, remove];
}
