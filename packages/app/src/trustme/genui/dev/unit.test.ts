// Pure helpers of the GenUI renderer (no UI opened): widget page messages, the prompt gate, widget
// sizes, the widget page HTML, chart models, spec state/form collection, ticks and decisions, and
// the renderer's catalog wiring.
//   nsh test src/trustme/genui/dev/unit.test.ts
import { describe, expect, test } from "nsh/test";
import { boxRadius, GENUI_COMPONENT_NAMES } from "../components";
import { chartModel, chartRows } from "../chart";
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
import { buildSealedWidgetHtml, sansStack, widgetTheme, type WidgetColors } from "../widget-page";
import { genuiBuild } from "../slot";
import {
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

describe("catalog wiring", () => {
  test("all 33 catalog components are listed by the renderer and by the protocol", () => {
    expect(GENUI_COMPONENT_NAMES).toHaveLength(33);
    expect([...GENUI_COMPONENT_NAMES].sort()).toEqual([...GENUI_COMPONENT_TYPES].sort());
  });

  test("GenUI tools are the three UI tools plus read_me, and only the UI tools get the lazy slot", () => {
    for (const name of ["render_spec", "show_widget", "edit_widget"]) {
      expect(genuiBuild.isTool(name)).toBe(true);
      expect(genuiToolName(name)).toBe(name);
    }
    expect(genuiBuild.isTool("read_me")).toBe(false);
    expect(genuiBuild.isTool("bash")).toBe(false);
    expect(genuiToolName("mcp__trustme__render_spec")).toBe("render_spec");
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
