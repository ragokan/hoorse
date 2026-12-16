// GenUI test scenarios: stored render_spec / show_widget / edit_widget calls as the session keeps them.
// Pure data, shared by the dev entry (Entry.tsx) and its tests.
import { checklistKey, withGenuiTick, type GenuiSpec } from "@hoorse/protocol/trustme/genui";

export interface ScenarioPart {
  id: string;
  name: "render_spec" | "show_widget" | "edit_widget";
  input: Record<string, unknown>;
  failed?: boolean;
}
export interface ScenarioMessage {
  parts: ScenarioPart[];
  metadata?: Record<string, unknown>;
}

const el = (type: string, props?: Record<string, unknown>, children?: string[]) => ({
  type,
  ...(props ? { props } : {}),
  ...(children ? { children } : {}),
});

const SALES = [
  { label: "Mon", value: 12 },
  { label: "Tue", value: 18 },
  { label: "Wed", value: 9 },
  { label: "Thu", value: 24 },
];

/** Every one of the 33 catalog components once. */
export const SPEC_ALL: GenuiSpec = {
  root: "root",
  elements: {
    root: el("Col", { gap: 3 }, [
      "header", "text", "caption", "divider", "fact", "badge", "icon", "alert", "spacer", "citation",
      "markdown", "diagram", "chart", "table", "steps", "timeline", "list", "tabs", "carousel", "box",
      "card", "row", "form",
    ]),
    header: el("Header", { text: "Trip plan", size: "xl" }),
    text: el("Text", { value: "Two days in Lisbon." }),
    caption: el("Caption", { value: "Updated today" }),
    divider: el("Divider"),
    fact: el("Fact", { label: "Budget", value: "$1,200", delta: "+4%", trend: "up" }),
    badge: el("Badge", { value: "Draft" }),
    icon: el("Icon", { name: "check" }),
    alert: el("Alert", { title: "Heads up", description: "Rain on Friday", variant: "warning" }),
    spacer: el("Spacer", { size: 8 }),
    citation: el("Citation", { title: "City guide", url: "https://example.test/guide" }),
    markdown: el("Markdown", { value: "**Bold** and a list:\n\n- one\n- two" }),
    diagram: el("Diagram", { code: "graph TD; A-->B", title: "Flow" }),
    chart: el("Chart", { variant: "bar", title: "Sales", data: SALES }),
    table: el("Table", { columns: [{ label: "Item" }, { label: "Qty", align: "end" }], rows: [["Milk", "2"], ["Eggs", "12"]] }),
    steps: el("Steps", { steps: [{ title: "Book", description: "Flights" }, { title: "Pack" }] }),
    timeline: el("Timeline", { items: [{ title: "Depart", time: "Mon" }, { title: "Return", time: "Wed" }] }),
    list: el("ListView", {}, ["item"]),
    item: el("ListViewItem", { title: "Alfama", subtitle: "Old town" }),
    tabs: el("Tabs", { tabs: ["Day 1", "Day 2"] }, ["tab1", "tab2"]),
    tab1: el("Text", { value: "Castle and tram." }),
    tab2: el("Text", { value: "Belem and pasteis." }),
    carousel: el("Carousel", {}, ["slide1", "slide2"]),
    slide1: el("Text", { value: "Slide one" }),
    slide2: el("Text", { value: "Slide two" }),
    box: el("Box", {}, ["boxText"]),
    boxText: el("Text", { value: "In a box" }),
    card: el("Card", { title: "Packing" }, ["milk", "group"]),
    milk: el("Checkbox", { label: "Passport" }),
    group: el("CheckboxGroup", {
      label: "Bring",
      progress: true,
      options: [{ label: "Charger", value: "charger" }, { label: "Adapter", value: "adapter" }],
    }),
    row: el("Row", {}, ["yes", "no"]),
    yes: el("Button", { label: "Yes", action: { action: "sendMessage", text: "Yes please" } }),
    no: el("Button", { label: "No", buttonStyle: "outline", action: { action: "sendMessage", text: "No thanks" } }),
    form: el("Form", {}, ["name", "date", "team", "level", "mode", "send"]),
    name: el("Input", { label: "Name", name: "name", placeholder: "Your name" }),
    date: el("DatePicker", { label: "Day", name: "day" }),
    team: el("Select", { label: "Team", name: "team", options: [{ label: "Red", value: "red" }, { label: "Blue", value: "blue" }] }),
    level: el("Slider", { label: "Level", name: "level", min: 0, max: 10 }),
    mode: el("RadioGroup", { label: "Mode", name: "mode", options: [{ label: "Walk", value: "walk" }, { label: "Tram", value: "tram" }] }),
    send: el("Button", { label: "Send" }),
  },
};

/** Bar, line, area, sparkline and pie. */
export const SPEC_CHARTS: GenuiSpec = {
  root: "root",
  elements: {
    root: el("Col", { gap: 4 }, ["bar", "line", "area", "spark", "pie", "multi"]),
    bar: el("Chart", { variant: "bar", title: "Bars", data: SALES, showAxis: true }),
    line: el("Chart", { variant: "line", title: "Line", data: SALES, showAxis: true }),
    area: el("Chart", { variant: "area", title: "Area", data: SALES }),
    spark: el("Chart", { variant: "sparkline", data: SALES }),
    pie: el("Chart", { variant: "pie", title: "Share", data: [{ label: "Rent", value: 60 }, { label: "Food", value: 25 }, { label: "Fun", value: 15 }] }),
    multi: el("Chart", {
      variant: "bar",
      title: "Two series",
      showLegend: true,
      stacked: true,
      series: [
        { label: "Ada", data: SALES },
        { label: "Sam", data: SALES.map((point) => ({ ...point, value: point.value / 2 })) },
      ],
    }),
  },
};

export const SPEC_CHECKLIST: GenuiSpec = {
  root: "card",
  elements: {
    card: el("Card", { title: "Groceries" }, ["milk", "group"]),
    milk: el("Checkbox", { label: "Milk" }),
    group: el("CheckboxGroup", {
      label: "Bring",
      options: [{ label: "Eggs", value: "eggs" }, { label: "Bread", value: "bread" }],
    }),
  },
};
export const MILK_KEY = checklistKey("/__checks/milk", SPEC_CHECKLIST.state);
export const EGGS_KEY = checklistKey("/__checks/group", SPEC_CHECKLIST.state, "eggs");

export const SPEC_DECISION: GenuiSpec = {
  root: "col",
  elements: {
    col: el("Col", { gap: 2 }, ["ask", "row"]),
    ask: el("Text", { value: "Which one?" }),
    row: el("Row", {}, ["yes", "no"]),
    yes: el("Button", { label: "Yes", action: { action: "sendMessage", text: "yes please" } }),
    no: el("Button", { label: "No", action: { action: "sendMessage", text: "no thanks" } }),
  },
};

export const SPEC_FORM: GenuiSpec = {
  root: "form",
  elements: {
    form: el("Form", { on: { submit: { action: "sendMessage", text: "Submitted" } } }, ["name", "send"]),
    name: el("Input", { label: "Name", name: "name" }),
    send: el("Button", { label: "Send" }),
  },
};

const SPEC_PLAN: GenuiSpec = {
  root: "card",
  elements: {
    card: el("Card", {}, ["title", "body"]),
    title: el("Header", { text: "Plan v1" }),
    body: el("Text", { value: "Start here." }),
  },
};

export const SESSION_ID = "ses_fx_idle";

const spec = (id: string, title: string, value: GenuiSpec): ScenarioPart => ({ id, name: "render_spec", input: { title, spec: value } });
const widget = (id: string, title: string, html: string): ScenarioPart => ({ id, name: "show_widget", input: { title, html } });

const WIDGET_HTML = "<h3>Tip calculator</h3><p>Bill: <b>$40</b></p><button onclick=\"sendPrompt('Split it three ways')\">Split</button>";
// Shorter than a card's first 150 pt, and once loaded it fills the composer and asks to open a link: its size, the prompt
// and the link all have to cross the frame's bridge.
const BRIDGE_WIDGET_HTML = "<p>Dinner for three: <b>$14</b> each.</p><script>sendPrompt('Split it three ways');openLink('https://example.test/menu')</script>";

export const SCENARIOS: Record<string, ScenarioMessage[]> = {
  all: [{ parts: [spec("p_all", "Trip", SPEC_ALL)] }],
  charts: [{ parts: [spec("p_charts", "Charts", SPEC_CHARTS)] }],
  checklist: [{ parts: [spec("p_check", "Groceries", SPEC_CHECKLIST)] }],
  refuse: [{ parts: [spec("p_check", "Groceries", SPEC_CHECKLIST)] }],
  ticked: [
    {
      parts: [spec("p_check", "Groceries", SPEC_CHECKLIST)],
      metadata: withGenuiTick(withGenuiTick({}, "p_check", MILK_KEY, true), "p_check", EGGS_KEY, true),
    },
  ],
  decision: [{ parts: [spec("p_decide", "Choice", SPEC_DECISION)] }],
  form: [{ parts: [spec("p_form", "Form", SPEC_FORM)] }],
  replay: [
    { parts: [spec("p_v1", "Plan", SPEC_PLAN)] },
    {
      parts: [
        {
          id: "p_v2",
          name: "render_spec",
          input: { title: "Plan", patches: [{ op: "replace", path: "/elements/title/props/text", value: "Plan v2" }] },
        },
        { id: "p_bad", name: "render_spec", failed: true, input: { title: "Other", spec: SPEC_PLAN } },
      ],
    },
  ],
  bridge: [{ parts: [widget("w_bridge", "Dinner split", BRIDGE_WIDGET_HTML)] }],
  widgets: [
    {
      parts: [
        widget("w_calc", "Tip calculator", WIDGET_HTML),
        {
          id: "w_edit",
          name: "edit_widget",
          input: { title: "Tip calculator", edits: [{ old: "$40", new: "$55" }] },
        },
        {
          id: "w_miss",
          name: "edit_widget",
          input: { title: "Totals", edits: [{ old: "nothing", new: "x" }] },
        },
        widget("w_old", "Same", "<p>old</p>"),
        widget("w_new", "Same", "<p>new</p>"),
      ],
    },
  ],
};
