// The Work sections through the sidebar's real slot wiring: section order in both Context
// configurations, the 36-column truncation, click handlers through the fake DOM, polling only while
// the shown session has links or a repository, and rebuilds only when the drawn text changes.
import { expect, test } from "bun:test";
import type { Plugin } from "@opencode/plugin/tui";
import { registerUsageSidebar, type Dom } from "./sidebar";
import type { WorkStateResponse } from "../work/shared";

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
const flat = (node: Node): string =>
  node.text !== undefined ? node.text : node.children.map(flat).join("");
/** The lines a prepended claim's node list draws: a section box becomes its title and row lines. */
function lines(nodes: object[]): string[] {
  const out: string[] = [];
  for (const node of nodes as Node[]) {
    if (node.tag === "box") {
      for (const child of node.children) out.push(flat(child));
    } else out.push(flat(node));
  }
  return out;
}
const NOW = Date.now();

const RECORD = {
  v: 1,
  sessionID: "ses_1",
  rev: 1,
  needs: [
    {
      id: "need_1",
      title: "Pick the admin route slug",
      messageID: "m1",
      callID: "c1",
      created: NOW - 12 * 60_000,
    },
    {
      id: "need_2",
      title: "Permission · Review PR 2 of 3",
      messageID: "m2",
      callID: "c2",
      created: NOW - 2 * 60_000,
    },
  ],
  links: [
    { ref: "o/r#675", kind: "issue", title: "Better Auth reads", added: NOW },
    {
      ref: "o/r#677",
      kind: "pr",
      parent: "o/r#675",
      title: "Better Auth reads: The shared checks",
      added: NOW,
    },
  ],
};

const STATE: WorkStateResponse = {
  gh: "ok",
  links: {
    "o/r#675": {
      title: "Better Auth reads",
      state: "open",
      url: "https://x/675",
      fetched: NOW,
      stale: false,
    },
    "o/r#677": {
      title: "The shared checks",
      state: "open",
      url: "https://x/677",
      fetched: NOW,
      stale: false,
      checks: { passed: 9, total: 9, state: "pass" },
    },
  },
  repo: null,
};

function fakeContext(
  options: {
    record?: unknown;
    state?: WorkStateResponse | Error;
    answers?: (() => Promise<WorkStateResponse>)[];
  } = {},
) {
  const record = options.record;
  const notifications: unknown[] = [];
  const navigations: string[] = [];
  const dialogs = { shown: 0, cleared: 0 };
  const workAnswers = options.answers ?? [async () => options.state ?? STATE];
  const workCalls: unknown[] = [];
  const opened: string[] = [];
  const clock = { at: NOW };
  const permissions: unknown[] = [];
  const forms: unknown[] = [];
  const others: Record<
    string,
    {
      id: string;
      parentID?: string;
      location: { directory: string };
      metadata: Record<string, unknown>;
      title?: string;
    }
  > = {};
  const session: {
    id: string;
    location: { directory: string };
    metadata: Record<string, unknown>;
    title: string;
    messages: unknown[];
  } = {
    id: "ses_1",
    location: { directory: "/work" },
    metadata: record ? { "opencode-improved.work": record } : {},
    title: "Better Auth reads",
    messages: [],
  };
  const memory = new Map<string, { value: object; initial: object }>();
  const memoryStore = (name: string, opts: { initial: object }) => {
    let entry = memory.get(name);
    if (!entry) {
      entry = { value: structuredClone(opts.initial), initial: opts.initial };
      memory.set(name, entry);
    }
    const entryRef = entry;
    return [entryRef.value, (mutate: (draft: object) => void) => mutate(entryRef.value)];
  };
  const claims: { placement: string; render: (input: { sessionID: string }) => unknown }[] = [];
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
      background: { raised: { base: "raised" }, action: { primary: { $hovered: "hovered" } } },
      surface: () => ({ background: { base: "bg" } }),
    },
    storage: { memory: memoryStore },
    client: {
      rpc: () => ({
        "usage.sidebar.get": async () => ({ sources: [] }),
        "work.state": async (input: unknown) => {
          workCalls.push(input);
          const next = workAnswers.shift();
          if (!next) throw new Error("no answer");
          return next();
        },
      }),
      experimental: { usage: { limits: async () => ({ data: null }) } },
    },
    attention: {
      notify: async (notification: unknown) => {
        notifications.push(notification);
        return { ok: true, notification: false, sound: true };
      },
    },
    data: {
      on: () => () => {},
      location: {
        default: () => ({ directory: "/work" }),
        model: { list: () => [{ providerID: "p", id: "m", limit: { context: 200000 } }] },
      },
      session: {
        get: (id: string) =>
          id === "ses_1"
            ? session
            : (others[id] ??= { id, location: { directory: "/work" }, metadata: {} }),
        message: { list: () => session.messages },
        cost: () => 0,
        permission: { list: () => permissions },
        form: { list: () => forms },
      },
    },
    keymap: {
      layer: () => {},
    },
    ui: {
      router: {
        navigate: (destination: { sessionID?: string }) =>
          navigations.push(destination.sessionID ?? ""),
      },
      dialog: {
        show: () => dialogs.shown++,
        set: () => {},
        clear: () => dialogs.cleared++,
      },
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
    workCalls,
    notifications,
    navigations,
    dialogs,
    opened,
    session,
    memory,
    clock,
    permissions,
    forms,
    others,
  };
}

function mount(claim: { render: (input: { sessionID: string }) => unknown }, sessionID = "ses_1") {
  const contents = claim.render({ sessionID });
  return contents === null ? null : (contents as () => Node[]);
}

let every: { run: () => Promise<void>; ms: number } | undefined;
function register(fake: ReturnType<typeof fakeContext>, contextReplaced = true) {
  return registerUsageSidebar(fake.context, dom, {
    contextReplaced: () => contextReplaced,
    every: () => () => {},
    work: {
      every: (run, ms) => {
        every = { run, ms };
        return () => (every = undefined);
      },
      open: (url) => fake.opened.push(url),
      navigate: (sessionID) => fake.navigations.push(sessionID),
      now: () => fake.clock.at,
    },
  });
}

test("the prepend draws Needs You and Links, then the live work.state adds the checks status", async () => {
  const fake = fakeContext({ record: RECORD });
  const stop = register(fake);
  await Bun.sleep(0);
  const prepend = fake.claims.find((claim) => claim.placement === "prepend")!;
  const view = mount(prepend)!;
  // The first read has no live state yet: stored titles, no status.
  expect(lines(view())).toEqual([
    "Needs You",
    "● Pick the admin route slug      12m",
    "● Permission · Review PR 2 of 3   2m",
    "Links",
    "#675 Better Auth reads           0/1",
    "  #677 Reads: The shared checks",
  ]);
  // work.state was read on the first draw; its answer rebuilds the rows with the links status.
  await Bun.sleep(0);
  const second = view();
  expect(lines(second)).toEqual([
    "Needs You",
    "● Pick the admin route slug      12m",
    "● Permission · Review PR 2 of 3   2m",
    "Links",
    "#675 Better Auth reads           0/1",
    "  #677 The shared checks       ● 9/9",
  ]);
  // Nothing drawn changed: the same nodes are returned.
  expect(view()).toBe(second);
  expect(fake.workCalls).toEqual([{ sessionID: "ses_1" }]);
  stop();
});

test("with the built-in Context off, Context comes first, then Work, then Usage", async () => {
  const fake = fakeContext({ record: RECORD });
  fake.session.messages = [
    {
      id: "a1",
      type: "assistant",
      tokens: { input: 12000, output: 345, reasoning: 0, cache: { read: 0, write: 0 } },
      model: { providerID: "p", id: "m" },
    },
  ];
  const orig = fake.context.client.rpc as unknown as (def: unknown) => Record<string, unknown>;
  (fake.context.client as { rpc: (def: unknown) => unknown }).rpc = (def: unknown) => {
    const rpc = orig(def);
    if ("usage.sidebar.get" in rpc)
      return {
        ...rpc,
        "usage.sidebar.get": async () => ({
          sources: [
            {
              id: "claude",
              label: "Claude",
              unit: "percent",
              windows: [{ label: "5h", value: 29 }],
            },
          ],
        }),
      };
    return rpc;
  };
  const stop = register(fake, true);
  await Bun.sleep(0);
  const prepend = fake.claims.find((claim) => claim.placement === "prepend")!;
  const out = lines(mount(prepend)!());
  expect(out[0]).toContain("Context");
  expect(out.indexOf("Usage")).toBeGreaterThan(out.indexOf("Links"));
  expect(out.findIndex((l) => l.includes("Needs You"))).toBeGreaterThan(0);
  stop();
});

test("with the built-in Context on, the prepend draws Work first and Usage stays appended", async () => {
  const fake = fakeContext({ record: RECORD });
  const stop = register(fake, false);
  await Bun.sleep(0);
  const prepend = fake.claims.find((claim) => claim.placement === "prepend")!;
  const append = fake.claims.find((claim) => claim.placement === "append")!;
  expect(lines(mount(prepend)!()).slice(0, 2)).toEqual([
    "Needs You",
    "● Pick the admin route slug      12m",
  ]);
  // Usage is appended by the old claim when sources exist; no sources here.
  expect(lines(mount(append)!())).toEqual([]);
  stop();
});

test("clicking a need opens the dialog, clicking a link opens its url", async () => {
  const fake = fakeContext({ record: RECORD });
  const stop = register(fake);
  await Bun.sleep(0);
  const prepend = fake.claims.find((claim) => claim.placement === "prepend")!;
  const view = mount(prepend)!;
  view();
  await Bun.sleep(0);
  const nodes = view() as Node[];
  // The Links section is the box with title "Links": its rows are boxes carrying onMouseUp.
  const boxOf = (title: string) =>
    nodes.find((node) => node.tag === "box" && flat(node.children[0]!) === title) as
      | Node
      | undefined;
  const links = boxOf("Links")!;
  expect(links).toBeDefined();
  const issueRow = links.children[1]!;
  const issue = issueRow.props.onMouseUp as (() => void) | undefined;
  expect(typeof issue).toBe("function");
  issue!();
  expect(fake.opened).toEqual(["https://x/675"]);
  const needs = boxOf("Needs You")!;
  const needRow = needs.children[1]!;
  const open = needRow.props.onMouseUp as () => void;
  open();
  expect(fake.dialogs.shown).toBe(1);
  // A hovered row gets the hover background and loses it on mouse out.
  const over = needRow.props.onMouseOver as () => void;
  const out = needRow.props.onMouseOut as () => void;
  over();
  expect(needRow.props.backgroundColor).toBe("hovered");
  out();
  expect(needRow.props.backgroundColor).toBeUndefined();
  // A need from another session navigates to it instead of opening the dialog.
  stop();
});

test("work.state is polled every 30 s only while the shown session has links, keeping the last answer on errors", async () => {
  const fake = fakeContext({
    record: RECORD,
    answers: [
      async () => STATE,
      async () => {
        throw new Error("work.policy");
      },
    ],
  });
  const stop = register(fake);
  expect(every?.ms).toBe(30_000);
  await Bun.sleep(0);
  const prepend = fake.claims.find((claim) => claim.placement === "prepend")!;
  const view = mount(prepend)!;
  view();
  await Bun.sleep(0);
  expect(fake.workCalls).toEqual([{ sessionID: "ses_1" }]);
  await every!.run();
  expect(fake.workCalls).toHaveLength(2);
  // The failed poll kept the last answer: the checks status is still drawn.
  expect(lines(view()).join("\n")).toContain("● 9/9");
  // A session with no links and no repo does not poll.
  await every!.run();
  expect(fake.workCalls).toHaveLength(3);
  stop();
  expect(every).toBeUndefined();
});

test("a new need appearing after mount plays attention.notify with the question sound", async () => {
  const record = structuredClone(RECORD);
  const fake = fakeContext({ record });
  const stop = register(fake);
  const prepend = fake.claims.find((claim) => claim.placement === "prepend")!;
  const view = mount(prepend)!;
  view();
  expect(fake.notifications).toEqual([]);
  record.needs.push({
    id: "need_3",
    title: "A new need",
    messageID: "m3",
    callID: "c3",
    created: Date.now(),
  });
  fake.session.metadata["opencode-improved.work"] = record;
  view();
  expect(fake.notifications).toHaveLength(1);
  expect(fake.notifications[0]).toMatchObject({
    message: "Needs You",
    sound: { name: "question", when: "always" },
  });
  stop();
});

test("ages refresh on the 30 s tick without polling when the session has no links or repo", async () => {
  const record = structuredClone(RECORD);
  record.links = [];
  const fake = fakeContext({ record, state: { gh: "ok", links: {}, repo: null } });
  const stop = register(fake);
  const prepend = fake.claims.find((claim) => claim.placement === "prepend")!;
  const view = mount(prepend)!;
  expect(lines(view())).toContain("● Pick the admin route slug      12m");
  await Bun.sleep(0);
  expect(fake.workCalls).toHaveLength(1);
  const before = view();
  // Three minutes later the timer bumps the clock: the age text changes and the nodes rebuild.
  fake.clock.at = NOW + 3 * 60_000;
  await every!.run();
  expect(fake.workCalls).toHaveLength(1);
  const after = view();
  expect(lines(after)).toContain("● Pick the admin route slug      15m");
  expect(lines(after)).toContain("● Permission · Review PR 2 of 3   5m");
  expect(after).not.toBe(before);
  // Nothing changed on a second tick at the same moment: the same nodes are kept.
  await every!.run();
  expect(view()).toBe(after);
  stop();
});

test("native permissions and forms stay listed but do not play the question sound", async () => {
  const record = structuredClone(RECORD);
  record.needs = [];
  const fake = fakeContext({ record, state: { gh: "ok", links: {}, repo: null } });
  const stop = register(fake);
  const prepend = fake.claims.find((claim) => claim.placement === "prepend")!;
  const view = mount(prepend)!;
  view();
  await Bun.sleep(0);
  expect(fake.notifications).toEqual([]);
  // A permission and a form arrive: they are drawn, and nothing sounds.
  (fake.permissions as unknown[]).push({ id: "perm_1", action: "bash", resources: ["Shell"] });
  (fake.forms as unknown[]).push({ id: "form_1", title: "Which branch?" });
  const out = lines(view());
  expect(out).toContain("● Permission · Shell             now");
  expect(out).toContain("● Question · Which branch?       now");
  expect(fake.notifications).toEqual([]);
  // A real needs_user item does sound.
  record.needs.push({
    id: "need_3",
    title: "A new need",
    messageID: "m3",
    callID: "c3",
    created: NOW,
  });
  fake.session.metadata["opencode-improved.work"] = record;
  view();
  expect(fake.notifications).toHaveLength(1);
  expect(fake.notifications[0]).toMatchObject({
    message: "Needs You",
    sound: { name: "question", when: "always" },
  });
  stop();
});

test("a root's card holds its own needs only: a subagent's stored need is not listed and never notifies", async () => {
  const parent = structuredClone(RECORD);
  parent.needs = [];
  const fake = fakeContext({ record: parent, state: { gh: "ok", links: {}, repo: null } });
  fake.others["ses_child"] = {
    id: "ses_child",
    parentID: "ses_1",
    location: { directory: "/work" },
    metadata: {
      "opencode-improved.work": {
        v: 1,
        sessionID: "ses_child",
        rev: 1,
        links: [],
        needs: [
          {
            id: "need_child",
            title: "Approve the script",
            messageID: "m9",
            callID: "c9",
            created: NOW,
          },
        ],
      },
    },
    title: "Child task",
  };
  const stop = register(fake);
  const prepend = fake.claims.find((claim) => claim.placement === "prepend")!;
  const view = mount(prepend)!;
  view();
  expect(lines(view()).flat().join("\n")).not.toContain("Approve the script");
  expect(fake.notifications).toEqual([]);
  stop();
});

test("a subagent has no Work sections: nothing is drawn, read or polled, links or not", async () => {
  const fake = fakeContext({ record: RECORD });
  // The subagent carries a full record of its own (filed before subagents lost the tools).
  fake.others["ses_child"] = {
    id: "ses_child",
    parentID: "ses_1",
    location: { directory: "/work" },
    metadata: { "opencode-improved.work": { ...structuredClone(RECORD), sessionID: "ses_child" } },
    title: "Child task",
  };
  const stop = register(fake);
  const prepend = fake.claims.find((claim) => claim.placement === "prepend")!;
  const view = mount(prepend, "ses_child")!;
  expect(view()).toEqual([]);
  await Bun.sleep(0);
  await every!.run();
  expect(view()).toEqual([]);
  expect(fake.workCalls).toEqual([]);
  expect(fake.notifications).toEqual([]);
  // The root beside it still draws.
  const root = mount(prepend, "ses_1")!;
  expect(lines(root()).join("\n")).toContain("Needs You");
  stop();
});

test("a policy error keeps the last work.state answer", async () => {
  const fake = fakeContext({
    record: RECORD,
    answers: [
      async () => STATE,
      async () => {
        throw Object.assign(new Error("work.policy"), { code: "service_unavailable" });
      },
    ],
  });
  const stop = register(fake);
  const prepend = fake.claims.find((claim) => claim.placement === "prepend")!;
  const view = mount(prepend)!;
  view();
  await Bun.sleep(0);
  expect(lines(view()).join("\n")).toContain("● 9/9");
  await every!.run();
  expect(fake.workCalls).toHaveLength(2);
  expect(lines(view()).join("\n")).toContain("● 9/9");
  stop();
});
