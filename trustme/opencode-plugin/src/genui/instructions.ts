// What every agent's system prompt says about showing UI: short, the catalog and the rules stay behind read_me. The old
// daemon gave every agent with the tools a "Generative UI" section for the same reason: without it a model answers in
// plain text and never draws a chart.
import { GENUI_CATALOG } from "../../../../packages/protocol/src/trustme/genui-core";

export const chartKinds = (
  GENUI_CATALOG.components.Chart.props.properties.variant as { enum: readonly string[] }
).enum;

export const GENUI_INSTRUCTIONS = [
  "Show, don't only tell: when an answer is numbers, a comparison, a plan, a schedule, a checklist or a choice, draw it with",
  `render_spec instead of writing it out: charts (${chartKinds.join(", ")}), tables, timelines, steps, checklists, forms and buttons.`,
  "Call read_me once in a chat, before your first render_spec or show_widget: the catalog and the rules are there.",
  "Use show_widget only for a custom interactive tool the catalog can't express, such as a calculator.",
  "The person sees what you show, so add at most one short line to it. Keep it narrow: phones are 320 pt wide.",
  "Subagents can't show UI: they return what to show, and you show it.",
].join(" ");
