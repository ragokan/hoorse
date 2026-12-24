// Pure helpers of the GenUI renderer (no UI opened): widget page messages, the prompt gate, widget
// sizes, the widget page HTML, chart models, spec state/form collection, ticks and decisions, and
// the renderer's catalog wiring.
//   nsh test src/trustme/genui/dev/unit.test.ts
import { describe, expect, test } from "nsh/test";
import { boxRadius, GENUI_COMPONENT_NAMES, inputKeyboard } from "../components";
import { specIcon } from "../icons";
import { edgesSvg, FLOW_MAX_NODES, layoutFlowchart, parseFlowchart, wrapLabel, type Flowchart, type FlowLayout } from "../flowchart";
import { FLOW_LOOP, FLOW_ORDER } from "./scenarios";
import { fractionOf, gaugeModel, progressModel, statModel } from "../meters";
import { axisLabelRoom, chartModel, chartRows, chartTip, scatterDomains, scatterRows } from "../chart";
import {
  actionText,
  checklistPath,
  collectFormValues,
  createSpecStateStore,
  fieldPath,
  fieldText,
  records,
  stringList,
} from "../state";
import {
  actionWinner,
  claimAction,
  partTicks,
  releaseAction,
  requestTick,
  resetGenuiState,
  setGenuiTransport,
  tickValue,
  watchGenuiTicks,
} from "../ticks";
import {
  createWidgetPromptGate,
  createWidgetSizes,
  dispatchWidgetMessage,
  parseWidgetMessage,
  WIDGET_MAX_HEIGHT,
  WIDGET_SIZES_LIMIT,
  WIDGET_START_HEIGHT,
  widgetHeight,
  widgetLinkRequest,
  type WidgetHost,
} from "../widget-messages";
import { buildSealedWidgetHtml, isLight, sansStack, widgetTheme, type WidgetColors } from "../widget-page";
import { genuiBuild } from "../slot";
import {
  GENUI_CATALOG,
  GENUI_COMPONENT_TYPES,
  genuiToolName,
  WIDGET_DRAFT_MAX_LENGTH,
  WIDGET_PROMPT_INTERVAL_MS,
  WIDGET_PROMPT_MAX_LENGTH,
  withGenuiTick,
} from "@hoorse/protocol/trustme/genui";

const COLORS: WidgetColors = {
  background: "#fafafa",
  surface1: "#ffffff",
  muted: "#f0f0f0",
  foreground: "#111111",
  mutedForeground: "#666666",
  foregroundExtraMuted: "#777777",
  border: "#dddddd",
  fieldEdge: "#bbbbbb",
  primary: "#2244cc",
  accentForeground: "#ffffff",
  destructive: "#cc2222",
  success: "#22aa44",
  statusWarning: "#ccaa22",
  statusRunning: "#2288cc",
  chart1: "#1111aa",
  chart2: "#2222bb",
  chart3: "#3333cc",
  chart4: "#4444dd",
  chart5: "#5555ee",
};

function recorder(): WidgetHost & { readonly calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    prompt: (text) => calls.push("prompt:" + text),
    resize: (height) => calls.push("resize:" + height),
    openLink: (url) => calls.push("link:" + url),
  };
}

describe("widget page messages", () => {
  test("parses only well-formed messages", () => {
    expect(parseWidgetMessage('{"type":"sendPrompt","text":"Book it"}')).toEqual({ type: "sendPrompt", text: "Book it" });
    expect(parseWidgetMessage('{"type":"openLink","url":"https://a.test/x"}')).toEqual({ type: "openLink", url: "https://a.test/x" });
    expect(parseWidgetMessage('{"type":"resize","height":320}')).toEqual({ type: "resize", height: 320 });
    expect(parseWidgetMessage({ type: "resize", height: 300 })).toEqual({ type: "resize", height: 300 });
    expect(parseWidgetMessage('{"type":"sendPrompt","text":5}')).toBeUndefined();
    expect(parseWidgetMessage('{"type":"resize","height":"tall"}')).toBeUndefined();
    expect(parseWidgetMessage('{"type":"resize","height":1e999}')).toBeUndefined();
    expect(parseWidgetMessage('{"type":"unknown"}')).toBeUndefined();
    expect(parseWidgetMessage("not json")).toBeUndefined();
    expect(parseWidgetMessage(null)).toBeUndefined();
  });

  test("height starts at 150, clamps to 720 and never goes below 0", () => {
    expect(WIDGET_START_HEIGHT).toBe(150);
    expect(WIDGET_MAX_HEIGHT).toBe(720);
    expect(widgetHeight(undefined)).toBe(150);
    expect(widgetHeight(320)).toBe(320);
    expect(widgetHeight(900)).toBe(720);
    expect(widgetHeight(-4)).toBe(0);
  });

  test("only web links are offered, blank prompts dropped, the rest dispatched as written", () => {
    const host = recorder();
    dispatchWidgetMessage('{"type":"openLink","url":"javascript:alert(1)"}', host);
    dispatchWidgetMessage('{"type":"openLink","url":"file:///etc/passwd"}', host);
    dispatchWidgetMessage('{"type":"openLink","url":"https://a.test/x"}', host);
    dispatchWidgetMessage('{"type":"sendPrompt","text":"  Book the plumber "}', host);
    dispatchWidgetMessage('{"type":"sendPrompt","text":"   "}', host);
    dispatchWidgetMessage('{"type":"resize","height":410}', host);
    dispatchWidgetMessage({ type: "resize", height: 260 }, host);
    expect(host.calls).toEqual(["link:https://a.test/x", "prompt:  Book the plumber ", "resize:410", "resize:260"]);
  });

  test("link dialog asks before opening", () => {
    expect(widgetLinkRequest("https://a.test/x")).toEqual({
      title: "Open this link?",
      message: "https://a.test/x",
      confirmLabel: "Open",
    });
  });

  test("prompt gate: 4000 characters at most and never blank", () => {
    expect(WIDGET_PROMPT_MAX_LENGTH).toBe(4000);
    let now = 10_000;
    const admit = createWidgetPromptGate({ session: () => "a", live: () => true, now: () => now });
    expect(admit("x".repeat(4001), "")).toBe(false);
    expect(admit("   ", "")).toBe(false);
    expect(admit("x".repeat(4000), "")).toBe(true);
    now += WIDGET_PROMPT_INTERVAL_MS;
    expect(admit("Book it", "")).toBe(true);
  });

  test("prompt gate: one a second and turned-away prompts do not hold the next one back", () => {
    let now = 10_000;
    const admit = createWidgetPromptGate({ session: () => "a", live: () => true, now: () => now });
    expect(WIDGET_PROMPT_INTERVAL_MS).toBe(1000);
    expect(admit("one", "")).toBe(true);
    expect(admit("two", "")).toBe(false);
    now += 999;
    expect(admit("three", "")).toBe(false);
    now += 1;
    expect(admit("four", "")).toBe(true);
    now += 1000;
    expect(admit("x".repeat(4001), "")).toBe(false);
    expect(admit("five", "")).toBe(true);
  });

  test("prompt gate: the draft never grows past 16000 characters", () => {
    const admit = createWidgetPromptGate({ session: () => "a", live: () => true, now: () => 10_000 });
    expect(WIDGET_DRAFT_MAX_LENGTH).toBe(16000);
    expect(admit("x".repeat(100), "d".repeat(15_900))).toBe(false);
    expect(admit("x".repeat(99), "d".repeat(15_900))).toBe(true);
  });

  test("prompt gate: only from a card still shown, in the session it was shown in", () => {
    let session = "a";
    let live = true;
    const admit = createWidgetPromptGate({ session: () => session, live: () => live, now: () => 10_000 });
    session = "b";
    expect(admit("Book it", "")).toBe(false);
    session = "a";
    live = false;
    expect(admit("Book it", "")).toBe(false);
  });

  test("sizes are kept for 200 calls, least recently used first, clamped and per session", () => {
    expect(WIDGET_SIZES_LIMIT).toBe(200);
    const sizes = createWidgetSizes();
    for (let i = 0; i < 200; i++) sizes.set("a", "call-" + i, 100 + i);
    expect(sizes.size()).toBe(200);
    expect(sizes.get("a", "call-0")).toBe(100);
    sizes.set("a", "call-200", 300);
    expect(sizes.size()).toBe(200);
    expect(sizes.get("a", "call-1")).toBeUndefined();
    expect(sizes.get("a", "call-0")).toBe(100);
    expect(sizes.get("a", "call-200")).toBe(300);
    sizes.set("a", "tall", 5000);
    expect(sizes.get("a", "tall")).toBe(720);
    sizes.set("a", "neg", -3);
    expect(sizes.get("a", "neg")).toBe(0);
    expect(sizes.get("b", "call-0")).toBeUndefined();
    expect(sizes.size()).toBe(0);
    expect(sizes.get("a", "call-0")).toBeUndefined();
  });
});

describe("widget page", () => {
  test("app colours become the page's tokens", () => {
    const html = buildSealedWidgetHtml("<p>x</p>", widgetTheme(COLORS, true, "Inter"));
    expect(html).toMatch(/--color-text:\s*#111111/);
    expect(html).toMatch(/--color-accent:\s*#2244cc/);
    expect(html).toMatch(/--color-accent-text:\s*#ffffff/);
    expect(html).toMatch(/--color-danger:\s*#cc2222/);
    expect(html).toMatch(/--chart-1:\s*#1111aa/);
    expect(html).toMatch(/--chart-5:\s*#5555ee/);
    expect(html).toMatch(/--font-sans:\s*Inter/);
    expect(html).toContain("color-scheme:light");
    expect(buildSealedWidgetHtml("<p>x</p>", widgetTheme(COLORS, false, "Inter"))).toContain("color-scheme:dark");
  });

  test("the page follows the app's page colour: Trustme Light's is light, Trustme Dark's is dark", () => {
    expect(isLight("#fbfaf8")).toBe(true);
    expect(isLight("#1b1c1e")).toBe(false);
    expect(isLight("not a colour")).toBe(false);
  });

  test("font stacks name the UI face first, falling back to the system, and SF Mono for code", () => {
    expect(sansStack("")).toMatch(/^ui-sans-serif, system-ui,/);
    expect(sansStack("My Face")).toMatch(/^"My Face", ui-sans-serif/);
    expect(sansStack("Inter")).toMatch(/^Inter, ui-sans-serif/);
    const theme = widgetTheme(COLORS, true, "system-ui");
    expect(theme.variables["--font-mono"]).toMatch(/^ui-monospace, "SF Mono", SFMono-Regular, Menlo,/);
    expect(theme.variables["--font-mono"]).toMatch(/, monospace$/);
  });

  test("the page has the app's background and no margin, embeds the widget and reports height and bridge messages", () => {
    const html = buildSealedWidgetHtml("<p>x</p>", widgetTheme(COLORS, true, "Inter"));
    expect(html).toContain("html,body{margin:0;padding:0;background:var(--color-background)}");
    expect(html).toContain("body{display:flow-root}");
    expect(html).toMatch(/body\{[^}]*font-size:\d+px/);
    expect(html).toContain("<body><p>x</p>");
    expect(html).toContain('type:"resize"');
    expect(html).toContain('type:"sendPrompt"');
    expect(html).toContain('type:"openLink"');
    expect(html).toContain("window.nsh.postMessage");
    expect(html).toContain("ResizeObserver");
  });

  test("the page stays sealed: no network, no frames, no remote sources", () => {
    const html = buildSealedWidgetHtml("<p>x</p>", widgetTheme(COLORS, true, "Inter"));
    expect(html).toContain("default-src 'none'");
    expect(html).toContain("connect-src 'none'");
    expect(html).toContain("frame-src 'none'");
    expect(html).toContain("form-action 'none'");
    expect(html).toContain("img-src data: blob:");
    expect(html).not.toMatch(/https?:\/\//);
  });
});

describe("chart model", () => {
  const SALES = [
    { label: "Mon", value: 12 },
    { label: "Tue", value: 1234.5 },
    { label: "Wed", value: 3 },
  ];

  test("single series uses chart-1 unless it names a colour; several series take the palette in turn", () => {
    expect(chartModel({ variant: "bar", data: SALES }).series[0]!.tone).toBe("chart-1");
    expect(chartModel({ variant: "bar", color: "secondary", data: SALES }).series[0]!.tone).toBe("secondary");
    const multi = chartModel({ variant: "bar", series: [{ data: SALES }, { data: SALES }, { data: SALES }] });
    expect(multi.series.map((s) => s.tone)).toEqual(["chart-1", "chart-2", "chart-3"]);
    expect(chartModel({ series: [{ color: "emphasis", data: SALES }, { data: SALES }] }).series[0]!.tone).toBe("emphasis");
  });

  test("unknown variant falls back to bar; labels line up, missing points are zero", () => {
    expect(chartModel({ variant: "bogus", data: SALES }).variant).toBe("bar");
    const model = chartModel({
      variant: "line",
      series: [{ label: "Plan", data: [{ label: "Mon", value: 5 }, { value: 7 }] }, { label: "Actual", data: [{ label: "Mon", value: 6 }] }],
    });
    expect(model.count).toBe(2);
    expect(model.labels).toEqual(["Mon", undefined]);
    expect(model.series[0]!.values).toEqual([5, 7]);
    expect(model.series[1]!.values).toEqual([6, 0]);
    expect(model.series[1]!.label).toBe("Actual");
  });

  test("stacked only applies to bar and area; rows accumulate positive and negative values separately", () => {
    expect(chartModel({ variant: "line", stacked: true, data: SALES }).stacked).toBe(false);
    expect(chartModel({ variant: "bar", stacked: true, data: SALES }).stacked).toBe(true);
    const rows = chartRows({
      variant: "bar",
      stacked: true,
      series: [{ data: [{ value: 10 }, { value: -5 }, { value: 2 }] }, { data: [{ value: 4 }, { value: -3 }, { value: 6 }] }, { data: [{ value: 1 }, { value: 8 }, { value: 1 }] }],
    });
    expect(rows[0]).toEqual({ values: [10, 4, 1], base: [0, 10, 14], top: [10, 14, 15] });
    expect(rows[1]).toEqual({ values: [-5, -3, 8], base: [0, -5, 0], top: [-5, -8, 8] });
  });

  test("unstacked rows have zero base", () => {
    const rows = chartRows({ data: SALES });
    expect(rows).toHaveLength(3);
    expect(rows[1]).toEqual({ values: [1234.5], base: [0], top: [1234.5] });
  });

  test("pie slices come from data points, else summed series values with fallback labels", () => {
    expect(chartModel({ variant: "pie", data: [{ label: "A", value: 3 }, { value: 2 }] }).pie).toEqual([
      { label: "A", value: 3 },
      { label: "2", value: 2 },
    ]);
    expect(chartModel({ variant: "pie", series: [{ data: SALES }, { label: "Other", data: [{ value: 5 }, { value: 6 }] }] }).pie).toEqual([
      { label: "Series 1", value: 1249.5 },
      { label: "Other", value: 11 },
    ]);
  });

  test("the new kinds are known; a radar needs three axes, else it is a bar chart", () => {
    expect(chartModel({ variant: "hbar", data: SALES }).variant).toBe("hbar");
    expect(chartModel({ variant: "scatter", data: SALES }).variant).toBe("scatter");
    expect(chartModel({ variant: "radar", data: SALES }).variant).toBe("radar");
    expect(chartModel({ variant: "radar", data: SALES.slice(0, 2) }).variant).toBe("bar");
    // Stacking is for bars across too, not for the dots and the polygon.
    expect(chartModel({ variant: "hbar", stacked: true, data: SALES }).stacked).toBe(true);
    expect(chartModel({ variant: "radar", stacked: true, data: SALES }).stacked).toBe(false);
  });

  test("scatter rows put every series' points at their x (their position without one), one dot per row", () => {
    const rows = scatterRows({
      variant: "scatter",
      series: [
        { label: "Ada", data: [{ x: 1.5, value: 3 }, { value: 4 }] },
        { label: "Sam", data: [{ x: 9, value: 2 }] },
      ],
    });
    expect(rows).toEqual([
      { x: 1.5, series: 0, value: 3, index: 0 },
      { x: 1, series: 0, value: 4, index: 1 },
      { x: 9, series: 1, value: 2, index: 0 },
    ]);
    // The bubble of row 2 is Sam's point: x and value, the series' colour.
    expect(chartTip({ variant: "scatter", series: [{ label: "Ada", data: [{ x: 1.5, value: 3 }] }, { label: "Sam", data: [{ x: 9, value: 2 }] }] }, 1)).toEqual({
      title: "9",
      rows: [{ dot: "bg-status-success", name: "Sam", value: "2" }],
    });
  });

  test("a scatter chart's axes reach a little past its points, so no dot is cut by the plot's edge", () => {
    const { x, y } = scatterDomains({ variant: "scatter", data: [{ x: 5, value: 100 }, { x: 15, value: 300 }] });
    expect(x[0]).toBeLessThan(5);
    expect(x[1]).toBeGreaterThan(15);
    expect(y[0]).toBeLessThan(100);
    expect(y[1]).toBeGreaterThan(300);
    expect(scatterDomains({ variant: "scatter", data: [{ x: 2, value: 7 }] })).toEqual({ x: [1.92, 2.08], y: [6.92, 7.08] });
    expect(scatterDomains({ variant: "scatter", data: [] })).toEqual({ x: [0, 1], y: [0, 1] });
  });

  test("a left axis gets room for its widest label, within bounds", () => {
    expect(axisLabelRoom(["0", "24"])).toBe(22);
    expect(axisLabelRoom(["0", "1,234.5"])).toBe(57);
    expect(axisLabelRoom([])).toBe(8);
    expect(axisLabelRoom(["A very long category name that would take half the chart"])).toBe(120);
  });

  test("the hover bubble names the point and each series' value, with thousands separated", () => {
    expect(chartTip({ variant: "bar", data: SALES }, 1)).toEqual({
      title: "Tue",
      rows: [{ dot: "bg-status-running", name: "", value: "1,234.5" }],
    });
    const two = chartTip({ variant: "line", series: [{ label: "Plan", data: SALES }, { label: "Actual", data: [{ value: 7 }] }] }, 0);
    expect(two?.title).toBe("Mon");
    expect(two?.rows.map((row) => [row.name, row.value])).toEqual([["Plan", "12"], ["Actual", "7"]]);
    // No label: the point's number; a point past the end: no bubble.
    expect(chartTip({ data: [{ value: 5 }] }, 0)?.title).toBe("1");
    expect(chartTip({ data: SALES }, 3)).toBeNull();
  });

  test("a pie slice's bubble gives its value and its share of the whole", () => {
    const tip = chartTip({ variant: "pie", data: [{ label: "Rent", value: 60 }, { label: "Food", value: 25 }, { label: "Fun", value: 15 }] }, 1);
    expect(tip?.title).toBe("Food");
    expect(tip?.rows[0]?.value).toBe("25 · 25%");
    expect(chartTip({ variant: "pie", data: [{ value: 1 }] }, 4)).toBeNull();
  });

  test("title trimmed or undefined; axis and legend flags default off", () => {
    const base = chartModel({ data: SALES });
    expect(base.title).toBeUndefined();
    expect(base.showAxis).toBe(false);
    expect(base.showLegend).toBe(false);
    expect(chartModel({ data: SALES, title: "  Sales  ", showAxis: true, showLegend: true })).toMatchObject({
      title: "Sales",
      showAxis: true,
      showLegend: true,
    });
  });
});

describe("spec state and form collection", () => {
  test("state store reads and writes JSON pointers without losing siblings", () => {
    const store = createSpecStateStore({ inputs: { name: "Ada" }, other: 1 });
    expect(store.get("/inputs/name")).toBe("Ada");
    store.set("/inputs/name", "Grace");
    store.set("/inputs/extra", "x");
    expect(store.get("/inputs/name")).toBe("Grace");
    expect(store.get("/inputs/extra")).toBe("x");
    expect(store.get("/other")).toBe(1);
    expect(store.snapshot()).toEqual({ inputs: { name: "Grace", extra: "x" }, other: 1 });
    // Escaped pointer tokens
    store.set("/a~1b", "slash");
    expect(store.get("/a~1b")).toBe("slash");
  });

  test("checklistPath and fieldPath honour bindings, names and prefixes", () => {
    expect(checklistPath("c1", { type: "Checkbox", props: { label: "Milk" } })).toBe("/__checks/c1");
    expect(checklistPath("c2", { type: "Checkbox", props: { bind: "/items/0/done" } })).toBe("/items/0/done");
    expect(checklistPath("c3", { type: "Checkbox", props: { defaultChecked: { $bindState: "/booked" } } })).toBe("/booked");
    expect(checklistPath("g1", { type: "CheckboxGroup", props: { options: [] } })).toBe("/__checks/g1");
    expect(checklistPath("g2", { type: "CheckboxGroup", props: { bind: "group/done" } })).toBe("/group/done");
    expect(fieldPath("i1", { type: "Input", props: { name: "email" } })).toBe("/email");
    // A name with slashes names nested state; tildes are escaped as JSON Pointer tokens.
    expect(fieldPath("i2", { type: "Input", props: { name: "a/b" } })).toBe("/a/b");
    expect(fieldPath("i2", { type: "Input", props: { name: "a~b/c" } })).toBe("/a~0b/c");
    expect(fieldPath("i3", { type: "Input", props: {} })).toBe("/inputs/i3");
    expect(fieldPath("s1", { type: "Select", props: { bind: "/choice" } })).toBe("/choice");
    expect(fieldPath("s2", { type: "Select", props: {} })).toBe("/selects/s2");
    expect(fieldPath("d1", { type: "DatePicker", props: {} })).toBe("/dates/d1");
    expect(fieldPath("sl1", { type: "Slider", props: {} })).toBe("/sliders/sl1");
    expect(fieldPath("r1", { type: "RadioGroup", props: {} })).toBe("/radios/r1");
    expect(fieldPath("x", { type: "Checkbox", props: {} })).toBe("/__checks/x");
  });

  test("fieldText shows booleans as Yes/No and arrays joined", () => {
    const store = createSpecStateStore({});
    expect(fieldText(store, "c", { type: "Checkbox", props: {} })).toBe("");
    expect(fieldText(store, "c", { type: "Checkbox", props: { defaultChecked: true } })).toBe("Yes");
    store.set("/selects/s", ["a", "b"]);
    expect(fieldText(store, "s", { type: "Select", props: {} })).toBe("a, b");
    store.set("/inputs/i", 42);
    expect(fieldText(store, "i", { type: "Input", props: {} })).toBe("42");
  });

  test("collectFormValues gathers named descendants with defaults skipped, arrays copied", () => {
    const spec = {
      root: "f",
      elements: {
        f: { type: "Form", props: {}, children: ["name", "choice", "geo", "box"] },
        name: { type: "Input", props: { name: "name", label: "Name" } },
        choice: { type: "Select", props: { name: "team", options: ["a", "b"] } },
        geo: { type: "CheckboxGroup", props: { name: "tags", options: [{ label: "A", value: "a" }, { label: "B", value: "b" }] } },
        box: { type: "Checkbox", props: { name: "ok", label: "OK" } },
      },
    };
    // Named controls bind at /<name>; checkboxes hold their value under /__checks/<id>.
    const store = createSpecStateStore({ name: "Ada", team: "b", __checks: { geo: ["a", "b"], box: true } });
    expect(collectFormValues(spec, store, ["name", "choice", "geo", "box"])).toEqual({
      name: "Ada",
      team: "b",
      tags: ["a", "b"],
      ok: true,
    });
    // Undefined and null values are left out.
    const empty = createSpecStateStore({});
    expect(collectFormValues(spec, empty, ["name", "choice"])).toEqual({});
  });

  test("actionText prefers explicit text, then params.text, then the label", () => {
    expect(actionText({ text: "Send it" }, "Send")).toBe("Send it");
    expect(actionText({ params: { text: "Nested" } }, "Send")).toBe("Nested");
    expect(actionText({}, "Send")).toBe("Send");
    expect(actionText({ text: "" }, "Send")).toBe("Send");
  });

  test("value helpers filter by shape", () => {
    expect(records([{ a: 1 }, null, 2, [], { b: 2 }])).toEqual([{ a: 1 }, { b: 2 }]);
    expect(stringList(["a", 2, "b", null])).toEqual(["a", "b"]);
  });
});

describe("ticks and decisions", () => {
  test("metadata ticks and local/broadcast overrides precedence", async () => {
    resetGenuiState();
    const metadata = withGenuiTick({ trustme: { author: "sam" } }, "p1", "/__checks/c", false);
    expect(tickValue("s1", "p1", "/__checks/c", metadata)).toBe(false);
    expect(tickValue("s1", "p1", "/__checks/none", metadata)).toBeUndefined();

    const host = { events: { subscribe: () => () => {} } } as never;
    // broadcast wins over metadata
    const seen: Array<(frame: unknown) => void> = [];
    const fakeHost = { events: { subscribe: (fn: (frame: unknown) => void) => { seen.push(fn); return () => {}; } } } as never;
    watchGenuiTicks(fakeHost);
    watchGenuiTicks(fakeHost); // idempotent
    expect(seen).toHaveLength(1);
    seen[0]!({ type: "event", event: { type: "trustme.genui.ticked", data: { sessionId: "s1", partId: "p1", key: "/__checks/c", checked: true } } });
    expect(tickValue("s1", "p1", "/__checks/c", metadata)).toBe(true);
    expect(partTicks("s1", "p1", metadata)).toEqual({ "/__checks/c": true });
    // overrides beat broadcast
    let sent: unknown = null;
    setGenuiTransport({ tick: async (_h, input) => { sent = input; } });
    const ok = await requestTick(host, { sessionId: "s1", partId: "p1", key: "/__checks/c", checked: false });
    expect(ok).toBe(true);
    expect(sent).toEqual({ sessionId: "s1", partId: "p1", key: "/__checks/c", checked: false });
    expect(tickValue("s1", "p1", "/__checks/c", metadata)).toBe(false);
    // ignored malformed broadcasts
    seen[0]!({ type: "event", event: { type: "other", data: {} } });
    seen[0]!({ type: "event", event: { type: "trustme.genui.ticked", data: { sessionId: "s1", partId: "p1", key: "/__checks/c", checked: "yes" } } });
    expect(tickValue("s1", "p1", "/__checks/c", metadata)).toBe(false);
    resetGenuiState();
    expect(tickValue("s1", "p1", "/__checks/c", metadata)).toBe(false);
  });

  test("a failed tick rolls back the optimistic value and returns false", async () => {
    resetGenuiState();
    const host = { events: { subscribe: () => () => {} } } as never;
    setGenuiTransport({ tick: async () => { throw new Error("refused"); } });
    const result = await requestTick(host, { sessionId: "s2", partId: "p2", key: "k", checked: true });
    expect(result).toBe(false);
    expect(tickValue("s2", "p2", "k", undefined)).toBeUndefined();
    // A failed second press restores the earlier optimistic value.
    let fail = false;
    setGenuiTransport({ tick: async () => { if (fail) throw new Error("nope"); } });
    expect(await requestTick(host, { sessionId: "s2", partId: "p2", key: "k", checked: true })).toBe(true);
    fail = true;
    expect(await requestTick(host, { sessionId: "s2", partId: "p2", key: "k", checked: false })).toBe(false);
    expect(tickValue("s2", "p2", "k", undefined)).toBe(true);
    setGenuiTransport(null);
    resetGenuiState();
  });

  test("claimAction lets only the first press win; releaseAction lets it be tried again", () => {
    resetGenuiState();
    expect(actionWinner("s", "p")).toBeUndefined();
    expect(claimAction("s", "p", "Yes")).toBe(true);
    expect(claimAction("s", "p", "No")).toBe(false);
    expect(actionWinner("s", "p")?.label).toBe("Yes");
    releaseAction("s", "p");
    expect(actionWinner("s", "p")).toBeUndefined();
    releaseAction("s", "p"); // no-op when nothing claimed
    expect(claimAction("s", "p", "No")).toBe(true);
    expect(actionWinner("s", "p")?.label).toBe("No");
    resetGenuiState();
  });
});

describe("spec icons", () => {
  const NAMES = (GENUI_CATALOG.components.Icon.props.properties.name as { enum: readonly string[] }).enum;

  test("every catalog icon name is drawn as its own glyph: no two names share one", () => {
    expect(NAMES).toHaveLength(24);
    const drawn = NAMES.map((name) => JSON.stringify(specIcon(name)));
    expect(new Set(drawn).size).toBe(NAMES.length);
    // The sparkles are the fallback for an unknown name, never a catalog name's drawing.
    for (const name of NAMES) expect([name, specIcon(name)]).not.toEqual([name, { asset: "sparkles" }]);
    expect(specIcon("no-such-icon")).toEqual({ asset: "sparkles" });
  });

  test("a glyph the icon set lacks is an SVG with its Lucide paths, and one it has is that icon", () => {
    expect(specIcon("check")).toEqual({ asset: "check" });
    const sun = specIcon("sun");
    expect("glyph" in sun && decodeURIComponent(sun.glyph)).toContain('<circle cx="12" cy="12" r="4"/>');
  });
});

describe("meters", () => {
  test("a fraction is clamped to the range, and an empty or backwards range is 0", () => {
    expect(fractionOf(50, 0, 100)).toBe(0.5);
    expect(fractionOf(-5, 0, 100)).toBe(0);
    expect(fractionOf(250, 0, 100)).toBe(1);
    expect(fractionOf(5, 10, 20)).toBe(0);
    expect(fractionOf(3, 1, 1)).toBe(0);
  });

  test("progress counts against max (100 by default) and writes the percentage unless told otherwise", () => {
    expect(progressModel({ value: 42 })).toEqual({ fraction: 0.42, label: "", text: "42%", tone: "default" });
    expect(progressModel({ value: 420, max: 600, label: "Budget", valueLabel: "$420 of $600", tone: "warning" })).toEqual({
      fraction: 0.7,
      label: "Budget",
      text: "$420 of $600",
      tone: "warning",
    });
    expect(progressModel({ value: 1, tone: "purple" }).tone).toBe("default");
    expect(progressModel({ value: "lots" }).fraction).toBe(0);
  });

  test("a gauge reads its value within min and max, and writes the number unless told otherwise", () => {
    expect(gaugeModel({ value: 7, min: 0, max: 10 })).toEqual({ fraction: 0.7, label: "", text: "7", tone: "default" });
    expect(gaugeModel({ value: 1234.5, max: 2000, label: "Steps" }).text).toBe("1,234.5");
    expect(gaugeModel({ value: 15, min: 10, max: 20, valueLabel: "Warm" })).toMatchObject({ fraction: 0.5, text: "Warm" });
  });

  test("a stat keeps its figures as text, a trend line only from two numbers, and progress within 0 to 100", () => {
    const stat = statModel({ label: "Steps", value: 8412, delta: "+4%", trend: "up", spark: [3, "x", 5, 8], progress: 140 });
    expect(stat).toMatchObject({ label: "Steps", value: "8412", delta: "+4%", trend: "up", upIsGood: true, spark: [3, 5, 8], progress: 100 });
    expect(statModel({ label: "A", value: 1, spark: [4] }).spark).toEqual([]);
    expect(statModel({ label: "A", value: 1 }).progress).toBeUndefined();
    expect(statModel({ label: "A", value: 1, upIsGood: false }).upIsGood).toBe(false);
  });
});

describe("catalog wiring", () => {
  test("all 36 catalog components are listed by the renderer and by the protocol", () => {
    expect(GENUI_COMPONENT_NAMES).toHaveLength(36);
    expect([...GENUI_COMPONENT_NAMES].sort()).toEqual([...GENUI_COMPONENT_TYPES].sort());
  });

  test("GenUI tools are the three UI tools plus read_me, and only the UI tools get the lazy slot", () => {
    for (const name of ["render_spec", "show_widget", "edit_widget"]) {
      expect(genuiBuild.isTool(name)).toBe(true);
      expect(genuiToolName(name)).toBe(name);
    }
    expect(genuiBuild.isTool("read_me")).toBe(false);
    expect(genuiBuild.isTool("bash")).toBe(false);
    expect(genuiToolName("read_me")).toBe("read_me");
    expect(genuiToolName("trustme_render_spec")).toBeUndefined();
  });
});

describe("a Box's corners", () => {
  test("follow the app's radii: a number up to 12, and \"full\" (once a pill) at 8", () => {
    expect([boxRadius(4), boxRadius(12), boxRadius(16), boxRadius(9999), boxRadius(-2)]).toEqual([4, 12, 12, 12, 0]);
    expect(boxRadius("full")).toBe(8);
    expect([boxRadius(undefined), boxRadius("large"), boxRadius(Number.NaN)]).toEqual([undefined, undefined, undefined]);
  });
});

describe("an Input's keyboard", () => {
  test("a number's has a decimal separator and a minus sign; text keeps the default", () => {
    expect([inputKeyboard("number"), inputKeyboard("text"), inputKeyboard("password")]).toEqual(["numbers-and-punctuation", undefined, undefined]);
  });
});

describe("a Mermaid flowchart", () => {
  const parsed = (source: string): Flowchart => {
    const chart = parseFlowchart(source);
    if (!chart) throw new Error("not read: " + source);
    return chart;
  };
  const laid = (source: string): FlowLayout => layoutFlowchart(parsed(source));
  const place = (layout: FlowLayout, id: string) => layout.nodes.find((placed) => placed.node.id === id)!;
  const centre = (layout: FlowLayout, id: string): [number, number] => {
    const node = place(layout, id);
    return [node.x + node.width / 2, node.y + node.height / 2];
  };

  test("reads the direction, shapes, text, labelled and dotted links, and A & B", () => {
    const chart = parsed(FLOW_ORDER);
    expect(chart.direction).toBe("LR");
    expect(chart.nodes.map((node) => [node.id, node.shape, node.label])).toEqual([
      ["A", "rect", "Order placed"],
      ["B", "diamond", "In stock?"],
      ["C", "round", "Pack it"],
      ["D", "rect", "Back-order"],
      ["E", "round", "Ship"],
      ["F", "round", "Notify"],
      ["G", "rect", "Done"],
    ]);
    const link = (from: string, to: string) => chart.edges.find((edge) => edge.from === from && edge.to === to)!;
    expect(link("B", "C")).toMatchObject({ label: "yes", line: "normal", arrow: true });
    expect(link("B", "D")).toMatchObject({ label: "no", arrow: true });
    expect(link("D", "C")).toMatchObject({ line: "dotted", arrow: true });
    expect(link("E", "G")).toMatchObject({ line: "thick" });
    expect(link("F", "G")).toMatchObject({ arrow: false });
    expect(["E", "F"].map((to) => link("C", to).from)).toEqual(["C", "C"]);
  });

  test("graph and flowchart without a direction go top down; TB is TD; ';' separates statements outside quotes", () => {
    expect(parsed("graph TD; A-->B").direction).toBe("TD");
    expect(parsed("flowchart\nA-->B").direction).toBe("TD");
    expect(parsed("graph TB\nA-->B").direction).toBe("TD");
    const quoted = parsed('graph BT\nA["One; two<br/>three"] <--> B');
    expect(quoted.nodes[0]!.label).toBe("One; two\nthree");
    expect(quoted.edges[0]).toMatchObject({ both: true, arrow: true });
  });

  test("skips styling and subgraph lines, and keeps the nodes inside a subgraph", () => {
    const chart = parsed("graph LR\n subgraph Kitchen\n  A --> B\n end\n classDef hot fill:#f00\n style A fill:#fff\n B --> C %% a comment");
    expect(chart.nodes.map((node) => node.id)).toEqual(["A", "B", "C"]);
    expect(chart.edges).toHaveLength(2);
  });

  test("a source it can't draw is null: another kind of diagram, a broken line, an unclosed text, too many nodes", () => {
    expect(parseFlowchart("sequenceDiagram\n A->>B: hi")).toBeNull();
    expect(parseFlowchart("graph TD; A-->B; B-->")).toBeNull();
    expect(parseFlowchart("graph TD; A[Open --> B")).toBeNull();
    expect(parseFlowchart("")).toBeNull();
    const many = "graph TD\n" + Array.from({ length: FLOW_MAX_NODES + 1 }, (_, i) => "N" + i).join("\n");
    expect(parseFlowchart(many)).toBeNull();
  });

  test("lays out in layers along the direction: a chain goes down, left to right for LR, and upward for BT", () => {
    const down = laid("graph TD; A-->B-->C");
    expect(centre(down, "A")[1]).toBeLessThan(centre(down, "B")[1]);
    expect(centre(down, "B")[1]).toBeLessThan(centre(down, "C")[1]);
    expect(Math.abs(centre(down, "A")[0] - centre(down, "C")[0])).toBeLessThan(1);
    const across = laid("graph LR; A-->B-->C");
    expect(centre(across, "A")[0]).toBeLessThan(centre(across, "B")[0]);
    expect(Math.abs(centre(across, "A")[1] - centre(across, "C")[1])).toBeLessThan(1);
    const up = laid("graph BT; A-->B");
    expect(centre(up, "A")[1]).toBeGreaterThan(centre(up, "B")[1]);
  });

  test("no two nodes overlap and every node and label lies inside the drawing, however it branches or loops", () => {
    for (const source of [FLOW_ORDER, FLOW_LOOP, "graph TD; A-->B; A-->C; A-->D; B-->E; C-->E; D-->E; E-->A; X-->E"]) {
      const layout = laid(source);
      for (const a of layout.nodes) {
        expect(a.x).toBeGreaterThanOrEqual(0);
        expect(a.y).toBeGreaterThanOrEqual(0);
        expect(a.x + a.width).toBeLessThanOrEqual(layout.width);
        expect(a.y + a.height).toBeLessThanOrEqual(layout.height);
        for (const b of layout.nodes)
          if (a !== b) expect(a.x + a.width <= b.x || b.x + b.width <= a.x || a.y + a.height <= b.y || b.y + b.height <= a.y).toBe(true);
      }
      for (const { label } of layout.edges)
        if (label) {
          expect(label.x).toBeGreaterThanOrEqual(0);
          expect(label.x + label.width).toBeLessThanOrEqual(layout.width);
        }
    }
  });

  test("a link starts at its source's far side and ends at its target's near side; a loop back ends at the node it returns to", () => {
    const layout = laid("graph TD; A-->B; B-->A");
    const a = place(layout, "A");
    const b = place(layout, "B");
    const [forward, back] = layout.edges;
    expect(Math.abs(forward!.points[0]![1] - (a.y + a.height)) < 0.5).toBe(true);
    expect(Math.abs(forward!.points.at(-1)![1] - (b.y)) < 0.5).toBe(true);
    expect(Math.abs(back!.points[0]![1] - (b.y)) < 0.5).toBe(true);
    expect(Math.abs(back!.points.at(-1)![1] - (a.y + a.height)) < 0.5).toBe(true);
  });

  test("a long link passes the layers between its ends, and a label sits on it", () => {
    const layout = laid("graph TD; A-->B-->C; A-->|skip| C");
    const skip = layout.edges.find((edge) => edge.edge.label === "skip")!;
    expect(skip.points).toHaveLength(3);
    expect(skip.label!.text).toBe("skip");
    // On the middle segment of its path, between layers, where no node stands.
    const [px, py] = skip.points[1]!;
    const [qx, qy] = skip.points[2]!;
    expect(Math.abs(skip.label!.x + skip.label!.width / 2 - (px + qx) / 2)).toBeLessThan(1);
    expect(Math.abs(skip.label!.y + skip.label!.height / 2 - (py + qy) / 2)).toBeLessThan(1);
  });

  test("wraps a long label at spaces, keeps the lines of a break, and draws links as one SVG with an arrowhead each", () => {
    expect(wrapLabel("Send the invitations to everyone on the list today")).toEqual(["Send the invitations", "to everyone on the", "list today"]);
    expect(wrapLabel("One\ntwo")).toEqual(["One", "two"]);
    const svg = decodeURIComponent(edgesSvg(laid("graph TD; A-->B; B-.-C; A==>C")));
    expect(svg.startsWith("data:image/svg+xml,<svg")).toBe(true);
    expect((svg.match(/<path d="M[^"]*C[^"]*" stroke-width/g) ?? []).length).toBe(3);
    expect((svg.match(/fill="#000" stroke="none"/g) ?? []).length).toBe(2);
    expect(svg).toContain('stroke-dasharray="4 4"');
    expect(svg).toContain('stroke-width="3"');
  });
});
