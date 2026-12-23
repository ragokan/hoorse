import { describe, expect, test } from "bun:test";
import { type } from "arktype";
import {
  GENUI_CATALOG,
  GENUI_COMPONENT_TYPES,
  GenuiTickRequest,
  WIDGET_FRAME_HTML,
  WIDGET_FRAME_HELLO,
  WIDGET_FRAME_POLICY,
  applySpecCall,
  applySpecPatches,
  applyWidgetEdits,
  checklistKey,
  genuiToolName,
  specOfCall,
  tickInMetadata,
  trustmeTicks,
  validateGenuiSpec,
  widgetAfter,
  widgetBefore,
  widgetFramePage,
  widgetFrameTagged,
  widgetSuperseded,
  withGenuiTick,
  type GenuiSpec,
} from "./genui";

const TRIP: GenuiSpec = {
  root: "card",
  elements: {
    card: { type: "Card", children: ["title", "choose", "done"] },
    title: { type: "Header", props: { text: "Where to?" } },
    choose: { type: "Row", children: ["rome", "paris"] },
    rome: {
      type: "Button",
      props: { label: "Rome", action: { action: "sendMessage", text: "Rome" } },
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
};

describe("genui catalog", () => {
  test("the catalog lists the 36 components and the chart kinds", () => {
    expect(GENUI_COMPONENT_TYPES).toHaveLength(36);
    for (const name of ["Progress", "Gauge", "Stat"]) expect(GENUI_COMPONENT_TYPES).toContain(name);
    expect(GENUI_COMPONENT_TYPES).toContain("Chart");
    expect(GENUI_CATALOG.components.Chart.props.properties.variant.enum).toEqual([
      "bar",
      "line",
      "pie",
      "sparkline",
      "area",
      "hbar",
      "scatter",
      "radar",
    ]);
  });

  test("Progress, Gauge and Stat validate: a number value (or a label and value for Stat) is required", () => {
    const one = (type: string, props: Record<string, unknown>) => ({
      root: "a",
      elements: { a: { type, props } },
    });
    expect(
      validateGenuiSpec(one("Progress", { value: 42, label: "Budget", tone: "warning" })),
    ).toEqual([]);
    expect(
      validateGenuiSpec(one("Gauge", { value: 7, min: 0, max: 10, valueLabel: "7 of 10" })),
    ).toEqual([]);
    expect(
      validateGenuiSpec(
        one("Stat", {
          label: "Steps",
          value: 8412,
          delta: "+4%",
          trend: "up",
          spark: [1, 2, 3],
          progress: 80,
        }),
      ),
    ).toEqual([]);
    expect(validateGenuiSpec(one("Progress", { label: "No value" }))).not.toEqual([]);
    expect(validateGenuiSpec(one("Progress", { value: 1, tone: "purple" }))).not.toEqual([]);
    expect(validateGenuiSpec(one("Stat", { label: "Steps" }))).not.toEqual([]);
  });

  test("the new chart kinds validate, and a scatter point may carry an x", () => {
    const chart = (props: Record<string, unknown>) => ({
      root: "a",
      elements: { a: { type: "Chart", props } },
    });
    for (const variant of ["hbar", "scatter", "radar"])
      expect([
        variant,
        validateGenuiSpec(chart({ variant, data: [{ label: "A", value: 1 }] })),
      ]).toEqual([variant, []]);
    expect(
      validateGenuiSpec(
        chart({ variant: "scatter", series: [{ label: "Sam", data: [{ x: 1.5, value: 3 }] }] }),
      ),
    ).toEqual([]);
    expect(
      validateGenuiSpec(chart({ variant: "scatter", data: [{ x: "wide", value: 3 }] })),
    ).not.toEqual([]);
  });

  test("validation accepts a valid spec and names each problem for the model", () => {
    expect(validateGenuiSpec(TRIP)).toEqual([]);
    expect(validateGenuiSpec({ root: "missing", elements: {} })).toEqual(
      expect.arrayContaining([
        expect.stringContaining("elements must not be empty"),
        expect.stringContaining("root: no element"),
      ]),
    );
    expect(
      validateGenuiSpec({ root: "a", elements: { a: { type: "Header", props: {} } } }),
    ).toEqual(
      expect.arrayContaining([
        expect.stringContaining("elements.a.props.text: missing required prop"),
      ]),
    );
    expect(validateGenuiSpec({ root: "a", elements: { a: { type: "Nope" } } })).toEqual(
      expect.arrayContaining([expect.stringContaining('unknown component "Nope"')]),
    );
    expect(
      validateGenuiSpec({ root: "a", elements: { a: { type: "Card", children: ["b"] } } }),
    ).toEqual(expect.arrayContaining([expect.stringContaining('no element "b"')]));
    expect(
      validateGenuiSpec({
        root: "a",
        elements: { a: { type: "Chart", props: { variant: "donut" } } },
      }),
    ).toEqual(
      expect.arrayContaining([
        expect.stringContaining(
          "expected one of bar, line, pie, sparkline, area, hbar, scatter, radar",
        ),
      ]),
    );
    expect(
      validateGenuiSpec({
        root: "a",
        elements: { a: { type: "Card", children: ["b"] }, b: { type: "Card", children: ["a"] } },
      }),
    ).toEqual(expect.arrayContaining([expect.stringContaining("cycle")]));
  });

  test("tool names accept bare and old prefixed names", () => {
    expect(genuiToolName("render_spec")).toBe("render_spec");
    expect(genuiToolName("mcp__trustme__show_widget")).toBe("show_widget");
    expect(genuiToolName("read")).toBeUndefined();
  });
});

describe("spec replay and patches", () => {
  test("patches add, replace and remove immutably across objects and arrays", () => {
    const next = applySpecPatches(TRIP, [
      { op: "replace", path: "/elements/title/props/text", value: "Pick a city" },
      { op: "add", path: "/elements/card/children/3", value: "tip" },
      {
        op: "add",
        path: "/elements/tip",
        value: { type: "Caption", props: { value: "Have a nice trip" } },
      },
      { op: "remove", path: "/elements/paris" },
    ]);
    expect(TRIP.elements.title?.props?.text).toBe("Where to?");
    expect(next.elements.title?.props?.text).toBe("Pick a city");
    expect(next.elements.card?.children).toEqual(["title", "choose", "done", "tip"]);
    expect(next.elements.tip?.type).toBe("Caption");
    expect(next.elements.paris).toBeUndefined();
    expect(
      validateGenuiSpec(
        applySpecPatches(next, [
          { op: "remove", path: "/elements/card/children/2" },
          { op: "remove", path: "/elements/paris" },
        ]),
      ),
    ).not.toEqual([]);
  });

  test("a patch call replays onto the latest spec with the same title, ignoring other titles", () => {
    const calls = [
      { name: "render_spec", toolUseId: "s1", input: { title: "Trip", spec: TRIP } },
      {
        name: "render_spec",
        toolUseId: "s2",
        input: {
          title: "Other",
          spec: { root: "t", elements: { t: { type: "Text", props: { value: "x" } } } },
        },
      },
      {
        name: "render_spec",
        toolUseId: "s3",
        input: {
          title: "Trip",
          patches: [{ op: "replace", path: "/elements/title/props/text", value: "Pick a city" }],
        },
      },
      {
        name: "render_spec",
        toolUseId: "s4",
        input: {
          title: "Trip",
          patches: [
            {
              op: "add",
              path: "/elements/note",
              value: { type: "Caption", props: { value: "Note" } },
            },
            { op: "add", path: "/elements/card/children/-", value: "note" },
          ],
        },
      },
    ];
    expect(specOfCall(calls, "s1")?.elements.title?.props?.text).toBe("Where to?");
    expect(specOfCall(calls, "s3")?.elements.title?.props?.text).toBe("Pick a city");
    expect(specOfCall(calls, "s4")?.elements.note?.type).toBe("Caption");
    expect(specOfCall(calls.slice(0, 3), "s4")).toBeUndefined();
    expect(
      applySpecCall(
        {
          title: "x",
          patches: [{ op: "replace", path: "/elements/title/props/text", value: "Hi" }],
        },
        TRIP,
      )?.elements.title?.props?.text,
    ).toBe("Hi");
  });

  test("a call stored with a stringified spec, patches or edits replays like the parsed call", () => {
    // OpenCode parses these arguments before the tool runs, but the stored call keeps the model's raw input.
    const calls = [
      {
        name: "render_spec",
        toolUseId: "s1",
        input: { title: "Trip", spec: JSON.stringify(TRIP) },
      },
      {
        name: "render_spec",
        toolUseId: "s2",
        input: {
          title: "Trip",
          patches: JSON.stringify([
            { op: "replace", path: "/elements/title/props/text", value: "Pick a city" },
          ]),
        },
      },
      { name: "show_widget", toolUseId: "w1", input: { title: "Clock", html: "<p>One</p>" } },
      {
        name: "edit_widget",
        toolUseId: "w2",
        input: { title: "Clock", edits: JSON.stringify([{ old: "One", new: "Two" }]) },
      },
    ];
    expect(specOfCall(calls, "s1")).toEqual(applySpecCall({ spec: TRIP }, undefined));
    expect(specOfCall(calls, "s2")?.elements.title?.props?.text).toBe("Pick a city");
    expect(widgetAfter(calls, "w2")).toBe("<p>Two</p>");
    expect(
      specOfCall([{ name: "render_spec", toolUseId: "x", input: { title: "T", spec: "{" } }], "x"),
    ).toBeUndefined();
  });
});

describe("widget replay and frame", () => {
  test("edits apply in order and the latest widget with a title is the base", () => {
    expect(applyWidgetEdits("<p>One</p>", [{ old: "One", new: "Two" }])).toEqual({
      ok: true,
      code: "<p>Two</p>",
    });
    expect(applyWidgetEdits("<p>One</p>", [{ old: "missing", new: "x" }])).toEqual({
      ok: false,
      error: "edit 1: old text was not found",
    });
    expect(applyWidgetEdits("<p>One</p>", [{ old: "", new: "x" }])).toEqual({
      ok: false,
      error: "edit 1: old must not be empty",
    });
    const calls = [
      {
        name: "show_widget",
        toolUseId: "w1",
        input: { title: "Clock", html: "<p>One</p>" },
        messageId: "m1",
      },
      {
        name: "show_widget",
        toolUseId: "w2",
        input: { title: "Other", html: "<p>Other</p>" },
        messageId: "m1",
      },
      {
        name: "edit_widget",
        toolUseId: "w3",
        input: { title: "Clock", edits: [{ old: "One", new: "Two" }] },
        messageId: "m2",
      },
      {
        name: "edit_widget",
        toolUseId: "w4",
        input: { title: "Clock", edits: [{ old: "nope", new: "x" }] },
        messageId: "m2",
      },
    ];
    expect(widgetBefore(calls, "Clock")?.code).toBe("<p>Two</p>");
    expect(widgetAfter(calls, "w1")).toBe("<p>One</p>");
    expect(widgetAfter(calls, "w3")).toBe("<p>Two</p>");
    expect(widgetAfter(calls, "w4")).toBeUndefined();
  });

  test("a later widget with the same title in the same message supersedes the earlier one", () => {
    const calls = [
      {
        name: "show_widget",
        toolUseId: "w1",
        input: { title: "Clock", html: "<p>One</p>" },
        messageId: "m1",
      },
      {
        name: "edit_widget",
        toolUseId: "w2",
        input: { title: "Clock", edits: [{ old: "One", new: "Two" }] },
        messageId: "m1",
      },
    ];
    expect(widgetSuperseded(calls, "w1")).toBe(true);
    expect(widgetSuperseded(calls, "w2")).toBe(false);
    expect(widgetSuperseded(calls.slice(0, 1), "w1")).toBe(false);
  });

  test("the frame page says hello, takes the widget HTML once, and the policy seals it", () => {
    const page = widgetFramePage();
    expect(page).toContain(WIDGET_FRAME_HELLO);
    expect(page).toContain(WIDGET_FRAME_HTML);
    expect(page).toContain("default-src 'none'");
    expect(page).toContain("connect-src 'none'");
    expect(WIDGET_FRAME_POLICY).toContain("sandbox allow-scripts");
    expect(WIDGET_FRAME_POLICY).toContain("img-src data: blob:");
    expect(WIDGET_FRAME_POLICY).toContain("connect-src 'none'");
  });

  test("loaded by URL with a tag, the frame posts tagged messages, also from the widget's own page", () => {
    const tag = "t".repeat(32);
    const frame = runFramePage("#" + tag);
    expect(widgetFrameTagged(frame.posted[0], tag)).toBe(
      JSON.stringify({ type: WIDGET_FRAME_HELLO }),
    );
    expect(widgetFrameTagged(frame.posted[0], "u".repeat(32))).toBeUndefined();
    frame.deliver({ type: WIDGET_FRAME_HTML, html: "<p>Dinner</p>" });
    expect(frame.written).toEqual(["<p>Dinner</p>"]);
    // The widget's page posts through window.nsh, which document.write leaves in place.
    const resize = JSON.stringify({ type: "resize", height: 40 });
    const send = frame.window.nsh!.postMessage.bind(frame.window.nsh);
    send(resize);
    expect(widgetFrameTagged(frame.posted[1], tag)).toBe(resize);
    expect(widgetFrameTagged({ tag, data: 1 }, tag)).toBeUndefined();
  });

  test("without a tag, or with the player's own bridge, the frame posts as before", () => {
    const untagged = runFramePage("#short");
    expect(untagged.window.nsh).toBeUndefined();
    expect(untagged.posted).toEqual([JSON.stringify({ type: WIDGET_FRAME_HELLO })]);
    const sent: string[] = [];
    const bridged = runFramePage("#" + "t".repeat(32), {
      postMessage: (data: string) => sent.push(data),
    });
    expect(sent).toEqual([JSON.stringify({ type: WIDGET_FRAME_HELLO })]);
    expect(bridged.posted).toEqual([]);
  });
});

describe("checklist ticks", () => {
  test("keys follow list item identity, and an option value is part of the key", () => {
    const state = {
      items: [
        { id: "milk", done: false },
        { id: "eggs", done: false },
      ],
    };
    expect(checklistKey("/items/0/done", state)).toBe("/items/~id=milk/done");
    expect(checklistKey("/items/1/done", state)).toBe("/items/~id=eggs/done");
    expect(checklistKey("/__checks/list", {}, "a/b")).toBe("/__checks/list#a~1b");
  });

  test("ticks live in metadata.trustme.ticks[partId][key] without losing other metadata", () => {
    const before = { trustme: { author: "alex", ticks: { p1: { k1: true } } }, other: 1 };
    const next = withGenuiTick(before, "p1", "k2", false);
    expect(next).toEqual({
      trustme: { author: "alex", ticks: { p1: { k1: true, k2: false } } },
      other: 1,
    });
    expect((before.trustme.ticks.p1 as Record<string, boolean>).k2).toBeUndefined();
    expect(trustmeTicks(next)).toEqual({ p1: { k1: true, k2: false } });
    expect(tickInMetadata(next, "p1", "k2")).toBe(false);
    expect(withGenuiTick(undefined, "p1", "k1", true)).toEqual({
      trustme: { ticks: { p1: { k1: true } } },
    });
  });

  test("the tick wire schema accepts the contract request and rejects bad payloads", () => {
    const valid = GenuiTickRequest({
      type: "trustme.genui.tick.request",
      requestId: "r1",
      sessionId: "ses_1",
      partId: "prt_1",
      key: "/items/~id=milk/done",
      checked: true,
    });
    expect(valid instanceof type.errors).toBe(false);
    expect(
      GenuiTickRequest({
        type: "trustme.genui.tick.request",
        requestId: "r1",
        sessionId: "ses_1",
        partId: "prt_1",
        key: "",
        checked: "yes",
      }),
    ).toBeInstanceOf(type.errors);
  });
});

/** Runs the frame page's script against a stand-in window, location and document. */
function runFramePage(hash: string, nsh?: { postMessage(data: string): void }) {
  const script = /<script>([\s\S]*)<\/script>/.exec(widgetFramePage())![1];
  const posted: unknown[] = [];
  const written: string[] = [];
  const listeners: ((event: { data: unknown }) => void)[] = [];
  const window: { nsh?: { postMessage(data: string): void }; [key: string]: unknown } = {
    nsh,
    parent: { postMessage: (message: unknown) => posted.push(message) },
    addEventListener: (_type: string, listener: (event: { data: unknown }) => void) =>
      listeners.push(listener),
    removeEventListener: () => {},
  };
  const document = { open() {}, write: (html: string) => written.push(html), close() {} };
  // oxlint-disable-next-line typescript/no-implied-eval -- the test runs the frame's script the way the web view does
  new Function("window", "location", "document", script)(window, { hash }, document);
  return {
    window,
    posted,
    written,
    deliver: (data: unknown) => {
      for (const listener of listeners) listener({ data: JSON.stringify(data) });
    },
  };
}
