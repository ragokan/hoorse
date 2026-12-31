// read_me's text: the spec format, the catalog and the widget rules. Kept short in the tools'
// descriptions; the model loads this only when it is about to draw UI.
import { GENUI_CATALOG } from "../../../../packages/protocol/src/trustme/genui";

export const UI_SHOWN =
  "Shown to the person. They see it, so don't repeat or summarize what it shows: reply with at most one short line for what it doesn't cover, or nothing.";

export const SPEC_RULES = [
  "A spec is { root, elements, state? }: elements maps id -> { type, props?, children? }, root names the top element, children lists element ids. Every element must reach from root. Use JSON patches ({ op: add|replace|remove, path, value? }) for small changes to the latest spec with the same title.",
  "Use the catalog's exact component types and prop names. Each component's props are validated: unknown or wrong-typed props are reported back for you to fix with patches under the same title.",
  "Buttons and clickable items act with an action object in props: { action: sendMessage, text: ... } or { action: setState, path: /some/state, value: ... } (also props.on: { press: action } and on submit/change/confirm/cancel events). sendMessage sends its text at once as the person's message. It is the spec's one decision: the first press wins for everyone who sees the spec and later presses are refused. Put text that stands on its own. Use setState for tabs and local state.",
  'A checkbox or CheckboxGroup outside a Form that binds state (props.defaultChecked/defaultValue = { "$bindState": "/path" }, or no binding -> /__checks/<element id>) is shared: every viewer sees the tick and you read it on your next turn. Give list items an id/key/label so ticks stay with items when the list changes. A control inside a Form is the viewer\'s own until submit.',
  "Images and remote resources don't load in a spec. Dates run from oldest to newest. Never put a secret in a spec.",
  "People often read on a phone 320 px wide: leave a Card's padding at its default, don't nest cards or bordered boxes, and don't give a Box a fixed width for layout.",
  "Answer with a short summary first; put the detail in the spec. Call read_me before writing a spec or widget, not in every turn.",
];

export const WIDGET_RULES = [
  "show_widget shows model-written HTML in a sealed frame: no network, no CDN, no remote scripts, styles, images, fonts or frames; inline scripts and styles, data: and blob: images work. Never make a network request or load a remote resource.",
  "The page gets the app's CSS variables: --color-background, --color-surface, --color-surface-muted, --color-text, --color-text-muted, --color-text-subtle, --color-border, --color-border-strong, --color-accent, --color-accent-text, --color-danger, --color-success, --color-warning, --color-info, --chart-1..--chart-5, --font-sans, --font-mono, --radius-sm/md/lg. 16 px body text, 22/18/16/14 px h1-h4, the app's background (leave the page background unset).",
  "A widget talks to the app only through window.sendPrompt(text) (fills the person's composer, never sends), window.openLink(url) / ordinary http(s) links (the person is asked first), and its own reported height (150 to 720 px). No tool calls, model context or clipboard. It has a fresh frame each time and no storage.",
  "edit_widget edits the latest widget with the same title by replacing old with new (each old must appear; keep edits small and unique). show_widget or edit_widget with the same title in one answer replaces the earlier one.",
  "Use a spec for ordinary structured answers (cards, tables, charts, forms, checklists) and a widget only when you need a bespoke interactive visualization or calculator that the catalog cannot express.",
];

let cached: string | undefined;
export function genuiGuide(): string {
  if (cached) return cached;
  // One component to a line, without indentation: a chat carries this text from the first card it draws.
  const catalog = Object.entries(GENUI_CATALOG.components).map(
    ([name, component]) => `${name}: ${JSON.stringify(component)}`,
  );
  cached = [
    "# Trustme Generative UI",
    "",
    "You can show UI to the person with render_spec (a validated spec from the catalog), show_widget / edit_widget (sealed HTML), and load this guide with read_me. Subagents cannot show UI.",
    "",
    "## Spec rules",
    ...SPEC_RULES.map((rule) => "- " + rule),
    "",
    "## Widget rules",
    ...WIDGET_RULES.map((rule) => "- " + rule),
    "",
    "## Spec example",
    JSON.stringify({
      title: "Trip",
      spec: {
        root: "card",
        elements: {
          card: { type: "Card", children: ["title", "choose", "done"] },
          title: { type: "Header", props: { text: "Where to?" } },
          choose: {
            type: "Row",
            children: ["rome", "paris"],
          },
          rome: {
            type: "Button",
            props: { label: "Rome", action: { action: "sendMessage", text: "Let's go to Rome" } },
          },
          paris: {
            type: "Button",
            props: { label: "Paris", action: { action: "sendMessage", text: "Paris" } },
          },
          done: {
            type: "Checkbox",
            props: { label: "Booked", defaultChecked: { $bindState: "/booked" } },
          },
        },
        state: { booked: false },
      },
    }),
    "",
    `## Component catalog (${Object.keys(GENUI_CATALOG.components).length} components)`,
    ...catalog,
  ].join("\n");
  return cached;
}
