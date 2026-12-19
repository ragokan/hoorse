import { expect, test } from "bun:test";
import type { Plugin } from "@opencode/plugin/tui";
import { standIn } from "../../test-utils/stand-in";
import type { UsageSource } from "../usage-sidebar/rpc";
import { isRecord } from "../shared/record";
import { dom, type Node } from "./fake-dom";
import { registerUsageSidebar } from "./sidebar";

/**
 * A section as lines of text; a figure in a color other than muted shows as `[color:text]`, and a bold
 * one as `[color+bold:text]`. OpenTUI colors a span through `style.fg` and ignores a plain `fg` there.
 */
function lines(section: Node): string[] {
  const flat = (node: Node, bold = false): string => {
    if (node.text !== undefined) return node.text;
    if (node.tag === "b") return node.children.map((child) => flat(child, true)).join("");
    const inner = node.children.map((child) => flat(child)).join("");
    if (node.tag !== "span") return inner;
    const style = node.props.style;
    const fg = isRecord(style) ? style.fg : undefined;
    if (fg !== undefined && typeof fg !== "string") throw new Error("Expected a color token");
    const color = fg === "muted" ? undefined : fg;
    const marks = [color, bold ? "bold" : undefined].filter(Boolean).join("+");
    return marks ? `[${marks}:${inner}]` : inner;
  };
  return section.children.map((child) => flat(child));
}

const SOURCES: UsageSource[] = [
  {
    id: "claude",
    label: "Claude",
    unit: "percent",
    windows: [
      { label: "5h", value: 29 },
      { label: "7d", value: 80.4 },
    ],
  },
  {
    id: "opendesign",
    label: "OpenDesign",
    unit: "percent",
    windows: [
      { label: "5h", value: 12 },
      { label: "7d", value: 40 },
    ],
  },
];

type Answer<T> = () => Promise<T>;
const down = () => Promise.reject(new Error("down"));

interface RetiredSource extends Omit<UsageSource, "id" | "unit"> {
  id: "azure";
  unit: "usd";
}

function fakeContext(
  answers: Answer<{ sources: (UsageSource | RetiredSource)[] }>[],
  limitsAnswers: Answer<unknown>[] = [],
) {
  const store = { sources: [] as UsageSource[], opencode: null as unknown };
  const limitsCalls: unknown[] = [];
  const claims: {
    placement: string;
    render: (input: { sessionID: string }) => (() => Node[]) | null;
  }[] = [];
  const calls: unknown[] = [];
  const context = {
    location: { directory: "/work" },
    theme: {
      text: {
        base: "base",
        muted: "muted",
        feedback: {
          warning: { base: "warning" },
          error: { base: "error" },
          success: { base: "success" },
        },
      },
      border: { base: "border" },
      background: { action: { primary: { hovered: "hovered" } } },
    },
    storage: {
      memory: (name: string, options: { initial: object }) => {
        if (name === "usage-sidebar")
          return [store, (mutate: (draft: typeof store) => void) => mutate(store)];
        const memory = { states: {} } as object;
        Object.assign(memory, options.initial);
        return [memory, (mutate: (draft: object) => void) => mutate(memory)];
      },
    },
    client: {
      rpc: () => ({
        "usage.sidebar.get": (input: unknown, options: unknown) => {
          calls.push([input, options]);
          return (answers.shift() ?? down)();
        },
      }),
      experimental: {
        usage: {
          limits: (input: unknown) => {
            limitsCalls.push(input);
            return (limitsAnswers.shift() ?? down)();
          },
        },
      },
    },
    data: {
      on: () => () => {},
      location: {
        default: () => ({ directory: "/default" }),
      },
      session: {
        get: () => ({ location: { directory: "/work" } }),
        permission: { list: () => [] },
        form: { list: () => [] },
      },
    },
    attention: { notify: async () => ({ ok: true, notification: false, sound: false }) },
    ui: {
      router: { navigate: () => {} },
      slot(claim: Pick<(typeof claims)[number], "render">) {
        const placement = "prepend" in claim ? "prepend" : "append";
        claims.push({ placement, render: claim.render });
        return () => {};
      },
    },
  };
  return {
    context: standIn<Plugin.Context>(context),
    claims,
    calls,
    limitsCalls,
    store,
  };
}

/** Runs an accessor, lets the figures it asked for arrive, and runs it again. */
async function settled(view: () => Node[]) {
  view();
  await Bun.sleep(0);
  return view();
}

/** Mounts one claim and returns its accessor's nodes, as the slot's children memo reads them. */
function mount(claim: { render: (input: { sessionID: string }) => (() => Node[]) | null }) {
  return claim.render({ sessionID: "ses_1" });
}

test("the Work sections are prepended and Usage appended, so OpenCode's own sections sit between them", async () => {
  const fake = fakeContext([async () => ({ sources: SOURCES })]);
  const stop = registerUsageSidebar(fake.context, dom);
  await Bun.sleep(0);
  expect(fake.calls).toEqual([[{}, { location: { directory: "/work" } }]]);
  expect(fake.limitsCalls).toEqual([{ location: { directory: "/work" } }]);
  const [prepend, append] = fake.claims;
  expect([prepend.placement, append.placement]).toEqual(["prepend", "append"]);
  // A session with no work draws none of the Work sections.
  expect(mount(prepend)!()).toEqual([]);
  expect((await settled(mount(append)!)).map(lines)).toEqual([
    ["Usage", "Claude     5h %29 / 7d [warning:%80]", "OpenDesign 5h %12 / 7d %40"],
  ]);
  stop();
});

test("a Usage figure takes its tone from the percent used: grey at 40, warning at 70, bold warning at 92, danger at 100", async () => {
  const fake = fakeContext([
    async () => ({
      sources: [
        {
          id: "opendesign",
          label: "OpenDesign",
          unit: "percent",
          windows: [
            { label: "5h", value: 40 },
            { label: "7d", value: 70 },
          ],
        },
        {
          id: "claude",
          label: "Claude",
          unit: "percent",
          windows: [
            { label: "5h", value: 92 },
            { label: "7d", value: 100 },
          ],
        },
      ],
    }),
  ]);
  const stop = registerUsageSidebar(fake.context, dom);
  await Bun.sleep(0);
  const [prepend, append] = fake.claims;
  // The prepend claim always draws the Work sections; a session with no work draws none of them.
  expect(mount(prepend)!()).toEqual([]);
  expect(mount(append)!().map(lines)).toEqual([
    [
      "Usage",
      "Claude     5h [warning+bold:%92] / 7d [error:%100]",
      "OpenDesign 5h %40 / 7d [warning:%70]",
    ],
  ]);
  stop();
});

test("Usage nodes are kept while the figures hold, rebuilt when one changes, and left out without any", async () => {
  const od = (value: number): UsageSource[] => [
    { id: "opendesign", label: "OpenDesign", unit: "percent", windows: [{ label: "5h", value }] },
  ];
  const fake = fakeContext([
    async () => ({ sources: od(12) }),
    async () => ({ sources: od(12) }),
    async () => ({ sources: od(13) }),
    async () => ({ sources: [] }),
  ]);
  let tick: (() => Promise<void>) | undefined;
  const stop = registerUsageSidebar(fake.context, dom, {
    every: (run) => ((tick = run), () => {}),
  });
  await Bun.sleep(0);
  const view = mount(fake.claims[1])!;
  const first = view();
  expect(first.map(lines)).toEqual([["Usage", "OpenDesign 5h %12"]]);
  // A poll that brings the same figures re-runs the accessor without new nodes.
  await tick!();
  expect(view()).toBe(first);
  await tick!();
  expect(view().map(lines)).toEqual([["Usage", "OpenDesign 5h %13"]]);
  await tick!();
  expect(view()).toEqual([]);
  stop();
});

test("OpenCode Go comes before OpenDesign, keeps its figures through a failed read, and leaves with the plan", async () => {
  const meter = (percent: number, limited = false) => ({ percent, limited, resetsAt: 0 });
  const go = { rolling: meter(3), weekly: meter(64, true), monthly: meter(20) };
  const fake = fakeContext(
    [async () => ({ sources: SOURCES })],
    [async () => ({ data: { go } }), down, async () => ({ data: null })],
  );
  let tick: (() => Promise<void>) | undefined;
  const stop = registerUsageSidebar(fake.context, dom, {
    every: (run) => ((tick = run), () => {}),
  });
  await Bun.sleep(0);
  const view = mount(fake.claims[1])!;
  const withGo = [
    "Usage",
    "Claude     5h %29 / 7d [warning:%80]",
    "OpenCode   5h %3  / 7d [error:%100]",
    "OpenDesign 5h %12 / 7d %40",
  ];
  expect(view().map(lines)).toEqual([withGo]);
  await tick!();
  expect(view().map(lines)).toEqual([withGo]);
  await tick!();
  expect(view().map(lines)).toEqual([
    ["Usage", "Claude     5h %29 / 7d [warning:%80]", "OpenDesign 5h %12 / 7d %40"],
  ]);
  expect(fake.limitsCalls).toHaveLength(3);
  stop();
});

test("a source this version does not draw, such as the Azure costs an older plugin still answers, is left out", async () => {
  const retired: RetiredSource = {
    id: "azure",
    label: "Azure",
    unit: "usd",
    windows: [{ label: "1d", value: 10.2 }],
  };
  const fake = fakeContext([async () => ({ sources: [SOURCES[0], retired] })]);
  const stop = registerUsageSidebar(fake.context, dom);
  await Bun.sleep(0);
  expect(fake.store.sources.map((source) => source.id)).toEqual(["claude"]);
  expect(mount(fake.claims[1])!().map(lines)).toEqual([
    ["Usage", "Claude 5h %29 / 7d [warning:%80]"],
  ]);
  stop();
});

test("polls each minute, keeps the last figures when the server does not answer, and stops", async () => {
  const fake = fakeContext([
    async () => ({ sources: SOURCES }),
    async () => {
      throw new Error("down");
    },
    async () => ({ sources: SOURCES.slice(0, 1) }),
  ]);
  let tick: (() => Promise<void>) | undefined;
  let interval: number | undefined;
  const stop = registerUsageSidebar(fake.context, dom, {
    every(run, ms) {
      tick = run;
      interval = ms;
      return () => (tick = undefined);
    },
  });
  await Bun.sleep(0);
  expect(interval).toBe(60_000);
  expect(fake.store.sources).toHaveLength(2);
  await tick!();
  expect(fake.calls).toHaveLength(2);
  expect(fake.store.sources).toHaveLength(2);
  await tick!();
  expect(fake.store.sources).toHaveLength(1);
  stop();
  expect(tick).toBeUndefined();
});
