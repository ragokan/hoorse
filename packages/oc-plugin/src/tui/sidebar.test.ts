import { expect, test } from "bun:test";
import type { Plugin } from "@opencode/plugin/tui";
import type { UsageSource } from "../usage-sidebar/rpc";
import { registerUsageSidebar, type Dom } from "./sidebar";

interface Node {
  tag?: string;
  text?: string;
  props: Record<string, unknown>;
  children: Node[];
}
const dom: Dom = {
  createElement: (tag) => ({ tag, props: {}, children: [] }),
  createTextNode: (text) => ({ text, props: {}, children: [] }),
  insertNode: (parent, node) => (parent as Node).children.push(node as Node),
  setProp: (node, name, value) => ((node as Node).props[name] = value),
};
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
    const style = node.props.style as { fg?: unknown } | undefined;
    const color = style?.fg === undefined || style.fg === "muted" ? undefined : String(style.fg);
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

function fakeContext(
  answers: Answer<{ sources: UsageSource[] }>[],
  limitsAnswers: Answer<unknown>[] = [],
) {
  const store = { sources: [] as UsageSource[], opencode: null as unknown };
  const limitsCalls: unknown[] = [];
  const claims: { placement: string; render: (input: { sessionID: string }) => unknown }[] = [];
  const calls: unknown[] = [];
  const session = {
    messages: [
      {
        id: "a1",
        type: "assistant",
        tokens: { input: 12000, output: 345, reasoning: 0, cache: { read: 0, write: 0 } },
        model: { providerID: "p", id: "m" },
      },
    ],
    cost: 1.5,
    // The session's own spend; `cost` above is its family's, as `data.session.cost` answers for a root.
    info: { cost: 1.5 } as { cost: number; parentID?: string },
  };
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
      background: { raised: { base: "raised" } },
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
        model: { list: () => [{ providerID: "p", id: "m", limit: { context: 200000 } }] },
      },
      session: {
        get: () => ({ location: { directory: "/work" }, ...session.info }),
        message: { list: () => session.messages },
        cost: () => session.cost,
        permission: { list: () => [] },
        form: { list: () => [] },
      },
    },
    attention: { notify: async () => ({ ok: true, notification: false, sound: false }) },
    ui: {
      router: { navigate: () => {} },
      dialog: { show: () => {}, set: () => {}, clear: () => {} },
      slot(claim: Record<string, unknown>) {
        const placement = "prepend" in claim ? "prepend" : "append";
        claims.push({ placement, render: claim.render as (typeof claims)[number]["render"] });
        return () => {};
      },
    },
  };
  return {
    context: context as unknown as Plugin.Context,
    claims,
    calls,
    limitsCalls,
    session,
    store,
  };
}

/** Mounts one claim and returns its accessor's nodes, as the slot's children memo reads them. */
function mount(claim: { render: (input: { sessionID: string }) => unknown }) {
  const contents = claim.render({ sessionID: "ses_1" });
  return contents === null ? null : (contents as () => Node[]);
}

test("with the built-in Context off, Context and then Usage come first in the sidebar", async () => {
  const fake = fakeContext([async () => ({ sources: SOURCES })]);
  const stop = registerUsageSidebar(fake.context, dom, { contextReplaced: () => true });
  await Bun.sleep(0);
  expect(fake.calls).toEqual([[{}, { location: { directory: "/work" } }]]);
  expect(fake.limitsCalls).toEqual([{ location: { directory: "/work" } }]);
  const [prepend, append] = fake.claims;
  expect([prepend!.placement, append!.placement]).toEqual(["prepend", "append"]);
  expect(mount(append!)).toBeNull();
  const nodes = mount(prepend!)!();
  expect(nodes.map(lines)).toEqual([
    ["Context", "12,345 tokens", "6% used", "$1.50 spent"],
    ["Usage", "Claude     5h %29 / 7d [warning:%80]", "OpenDesign 5h %12 / 7d %40"],
  ]);
  // Nothing about the session's Work, so the always-on prepend is just the old two sections.
  stop();
});

test("the Context copy adds OpenCode 2.6.0's cache hit and a root's subagent spend", async () => {
  const fake = fakeContext([down]);
  fake.session.messages = [
    {
      id: "a1",
      type: "assistant",
      tokens: { input: 3000, output: 345, reasoning: 0, cache: { read: 9000, write: 0 } },
      model: { providerID: "p", id: "m" },
    },
  ];
  // The family spent $1.50, the root itself $1.20.
  fake.session.info = { cost: 1.2 };
  const stop = registerUsageSidebar(fake.context, dom, { contextReplaced: () => true });
  await Bun.sleep(0);
  const context = () => mount(fake.claims[0]!)!().map(lines)[0];
  expect(context()).toEqual([
    "Context",
    "12,345 tokens",
    "6% used",
    "75% cached",
    "$1.50 spent",
    "$0.30 subagents",
  ]);
  // A child's cost is its own, so it shows no subagent line; a step that read no cache is a cold start.
  fake.session.info = { cost: 1.5, parentID: "ses_root" };
  fake.session.messages = [
    ...fake.session.messages,
    {
      id: "a2",
      type: "assistant",
      tokens: { input: 12000, output: 345, reasoning: 0, cache: { read: 0, write: 0 } },
      model: { providerID: "p", id: "m" },
    },
  ];
  expect(context()).toEqual([
    "Context",
    "12,345 tokens",
    "6% used",
    "cold start · 0% cached",
    "$1.50 spent",
  ]);
  stop();
});

test("with the built-in Context on, Usage alone goes after the built-in sections", async () => {
  const fake = fakeContext([async () => ({ sources: SOURCES.slice(1) })]);
  const stop = registerUsageSidebar(fake.context, dom, { contextReplaced: () => false });
  await Bun.sleep(0);
  const [prepend, append] = fake.claims;
  // The prepend always draws; with no Work for this session it is empty here.
  expect(mount(prepend!)!().map(lines)).toEqual([]);
  expect(mount(append!)!().map(lines)).toEqual([["Usage", "OpenDesign 5h %12 / 7d %40"]]);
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
  const stop = registerUsageSidebar(fake.context, dom, { contextReplaced: () => false });
  await Bun.sleep(0);
  const [prepend, append] = fake.claims;
  // The prepend claim always draws the Work sections; a session with no work draws none of them.
  expect(mount(prepend!)!()).toEqual([]);
  expect(mount(append!)!().map(lines)).toEqual([
    [
      "Usage",
      "Claude     5h [warning+bold:%92] / 7d [error:%100]",
      "OpenDesign 5h %40 / 7d [warning:%70]",
    ],
  ]);
  stop();
});

test("nodes are kept while the figures hold, rebuilt when one changes, and a section without any is left out", async () => {
  const fake = fakeContext([async () => ({ sources: [] })]);
  const stop = registerUsageSidebar(fake.context, dom, { contextReplaced: () => true });
  await Bun.sleep(0);
  const view = mount(fake.claims[0]!)!;
  const first = view();
  expect(first.map(lines)).toEqual([["Context", "12,345 tokens", "6% used", "$1.50 spent"]]);
  // A streamed reply that has not moved the token count re-runs the accessor without new nodes.
  expect(view()).toBe(first);
  fake.session.messages[0]!.tokens.output = 1345;
  expect(view().map(lines)).toEqual([["Context", "13,345 tokens", "7% used", "$1.50 spent"]]);
  fake.session.messages = [];
  fake.session.cost = 0;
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
    contextReplaced: () => false,
    every: (run) => ((tick = run), () => {}),
  });
  await Bun.sleep(0);
  const view = mount(fake.claims[1]!)!;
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
  const retired = {
    id: "azure",
    label: "Azure",
    unit: "usd",
    windows: [{ label: "1d", value: 10.2 }],
  };
  const fake = fakeContext([
    async () => ({ sources: [SOURCES[0]!, retired as unknown as UsageSource] }),
  ]);
  const stop = registerUsageSidebar(fake.context, dom, { contextReplaced: () => false });
  await Bun.sleep(0);
  expect(fake.store.sources.map((source) => source.id)).toEqual(["claude"]);
  expect(mount(fake.claims[1]!)!().map(lines)).toEqual([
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
    contextReplaced: () => true,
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
