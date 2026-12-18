import { expect, test } from "bun:test";
import type { Plugin } from "@opencode/plugin";
import { TRUSTME_AGENT } from "./src/agents/base";
import { createGenuiTools, registerGenui } from "./src/genui/tools";
import { genuiGuide, UI_SHOWN } from "./src/genui/guide";
import {
  GENUI_CATALOG,
  validateGenuiSpec,
  type GenuiSpec,
} from "../../packages/protocol/src/trustme/genui-core";

const TRIP: GenuiSpec = {
  root: "card",
  elements: {
    card: { type: "Card", children: ["title", "choose", "done"] },
    title: { type: "Header", props: { text: "Where to?" } },
    choose: { type: "Row", children: ["rome", "paris"] },
    rome: {
      type: "Button",
      props: { label: "Rome", action: { action: "sendMessage", text: "Go to Rome" } },
    },
    paris: {
      type: "Button",
      props: { label: "Paris", action: { action: "sendMessage", text: "Go to Paris" } },
    },
    done: {
      type: "Checkbox",
      props: { label: "Booked", defaultChecked: { $bindState: "/booked" } },
    },
  },
  state: { booked: false },
};

interface FakeMessage {
  id: string;
  type: string;
  content: unknown[];
}

function fakeContext(messages: FakeMessage[] = [], parentID?: string) {
  const ctx = {
    session: {
      context: async () => messages,
      get: async ({ sessionID }: { sessionID: string }) => ({ id: sessionID, parentID }),
    },
  } as unknown as Plugin.Context;
  return ctx;
}

const callContext = (id = "call_1", sessionID = "ses_1") =>
  ({ id, sessionID, signal: new AbortController().signal }) as never;

interface Result {
  content: { type: string; text: string }[];
}
const textOf = (result: unknown) => (result as Result).content.map((part) => part.text).join("");

async function failure(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
    return "";
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

function tool(tools: ReturnType<typeof createGenuiTools>, name: string) {
  const found = tools.find((candidate) => candidate.name === name);
  if (!found) throw new Error("missing tool " + name);
  return found;
}

test("registerGenui adds the four GenUI tools through ctx.tool.transform", async () => {
  const added: string[] = [];
  const ctx = {
    ...fakeContext(),
    tool: {
      transform: async (edit: (editor: { add: (value: { name: string }) => void }) => void) =>
        edit({ add: (value) => added.push(value.name) }),
    },
  } as unknown as Plugin.Context;
  await registerGenui(ctx);
  expect(added).toEqual(["render_spec", "show_widget", "edit_widget", "read_me"]);
});

test("render_spec accepts a valid spec and rejects each malformed input with fixable feedback", async () => {
  const tools = createGenuiTools(fakeContext());
  const render = tool(tools, "render_spec");
  const ok = await render.execute({ title: "Trip", spec: TRIP } as never, callContext());
  expect(textOf(ok)).toBe(UI_SHOWN);

  expect(
    await failure(render.execute({ title: "", spec: TRIP } as never, callContext())),
  ).toContain("title must be 1 to 120");
  expect(
    await failure(render.execute({ title: "Trip\nX", spec: TRIP } as never, callContext())),
  ).toContain("one line");
  expect(await failure(render.execute({ title: "Trip" } as never, callContext()))).toContain(
    "exactly one of spec or patches",
  );
  expect(
    await failure(
      render.execute({ title: "Trip", spec: TRIP, patches: [] } as never, callContext()),
    ),
  ).toContain("exactly one of spec or patches");
  expect(
    await failure(
      render.execute(
        {
          title: "Bad",
          spec: { root: "a", elements: { a: { type: "Header", props: {} } } },
        } as never,
        callContext(),
      ),
    ),
  ).toContain("elements.a.props.text: missing required prop");
  expect(
    await failure(
      render.execute(
        { title: "Bad", spec: { root: "a", elements: { a: { type: "Nope" } } } } as never,
        callContext(),
      ),
    ),
  ).toContain('unknown component "Nope"');
  expect(
    await failure(
      render.execute(
        {
          title: "P",
          patches: [{ op: "replace", path: "/elements/title/props/text", value: "x" }],
        } as never,
        callContext(),
      ),
    ),
  ).toContain("No earlier spec titled");
  expect(
    await failure(
      render.execute(
        { title: "P", patches: [{ op: "move", path: "/elements/title" }] } as never,
        callContext(),
      ),
    ),
  ).toContain("patches[0].op must be add, replace or remove");
});

test("render_spec patches build on the latest spec with the same title, cached and after a restart", async () => {
  const tools = createGenuiTools(fakeContext());
  const render = tool(tools, "render_spec");
  await render.execute({ title: "Trip", spec: TRIP } as never, callContext("call_1"));
  const patched = await render.execute(
    {
      title: "Trip",
      patches: [{ op: "replace", path: "/elements/title/props/text", value: "Pick a city" }],
    } as never,
    callContext("call_2"),
  );
  expect(textOf(patched)).toBe(UI_SHOWN);
  // A different title is independent.
  expect(
    await failure(
      render.execute(
        {
          title: "Other",
          patches: [{ op: "replace", path: "/elements/title/props/text", value: "x" }],
        } as never,
        callContext("call_3"),
      ),
    ),
  ).toContain("No earlier spec titled");

  // After a restart the cache is empty: the stored tool calls seed the base.
  const stored: FakeMessage[] = [
    {
      id: "msg_1",
      type: "assistant",
      content: [
        {
          type: "tool",
          id: "prt_1",
          name: "render_spec",
          state: { status: "completed", input: { title: "Trip", spec: TRIP } },
        },
      ],
    },
  ];
  const restarted = createGenuiTools(fakeContext(stored));
  const next = await tool(restarted, "render_spec").execute(
    {
      title: "Trip",
      patches: [
        {
          op: "add",
          path: "/elements/note",
          value: { type: "Caption", props: { value: "Have fun" } },
        },
        { op: "add", path: "/elements/card/children/-", value: "note" },
      ],
    } as never,
    callContext("call_3"),
  );
  expect(textOf(next)).toBe(UI_SHOWN);
  // The current call (if already stored) is skipped as a base.
  const current: FakeMessage[] = [
    ...stored,
    {
      id: "msg_2",
      type: "assistant",
      content: [
        {
          type: "tool",
          id: "prt_2",
          name: "render_spec",
          state: { status: "completed", input: { title: "Trip", patches: [] } },
        },
      ],
    },
  ];
  const withCurrent = createGenuiTools(fakeContext(current));
  expect(
    await tool(withCurrent, "render_spec").execute(
      {
        title: "Trip",
        patches: [{ op: "replace", path: "/elements/title/props/text", value: "x" }],
      } as never,
      callContext("prt_2"),
    ),
  ).toBeDefined();
});

test("show_widget and edit_widget apply edits to the latest widget with the same title", async () => {
  const tools = createGenuiTools(fakeContext());
  const show = tool(tools, "show_widget");
  const edit = tool(tools, "edit_widget");
  await show.execute({ title: "Tip", html: "<p>Total: 10</p>" } as never, callContext("w1"));
  const edited = await edit.execute(
    { title: "Tip", edits: [{ old: "10", new: "12" }] } as never,
    callContext("w2"),
  );
  expect(textOf(edited)).toContain('Updated "Tip" (1 edits)');
  expect(
    await failure(
      edit.execute(
        { title: "Tip", edits: [{ old: "missing", new: "x" }] } as never,
        callContext("w3"),
      ),
    ),
  ).toContain("edit 1: old text was not found");
  expect(
    await failure(
      edit.execute({ title: "None", edits: [{ old: "a", new: "b" }] } as never, callContext("w4")),
    ),
  ).toContain("No widget titled");
  expect(
    await failure(show.execute({ title: "Tip", html: "   " } as never, callContext("w5"))),
  ).toContain("html must be non-empty");
  expect(
    await failure(edit.execute({ title: "Tip", edits: [] } as never, callContext("w6"))),
  ).toContain("1 to 50 edits");
  expect(
    await failure(
      show.execute({ title: "Big", html: "x".repeat(70_000) } as never, callContext("w7")),
    ),
  ).toContain("65536 bytes");
});

test("edit_widget seeds its base from stored calls after a restart", async () => {
  const stored: FakeMessage[] = [
    {
      id: "msg_1",
      type: "assistant",
      content: [
        {
          type: "tool",
          id: "prt_w1",
          name: "show_widget",
          state: { status: "completed", input: { title: "Clock", html: "<p>One</p>" } },
        },
      ],
    },
  ];
  const tools = createGenuiTools(fakeContext(stored));
  const ok = await tool(tools, "edit_widget").execute(
    { title: "Clock", edits: [{ old: "One", new: "Two" }] } as never,
    callContext("prt_w2"),
  );
  expect(textOf(ok)).toContain("Updated");
});

test("subagents cannot show UI; primary sessions can, and read_me returns the catalog guide", async () => {
  const child = createGenuiTools(fakeContext([], "ses_parent"));
  const deny = await failure(
    tool(child, "render_spec").execute({ title: "Trip", spec: TRIP } as never, callContext()),
  );
  expect(deny).toContain("Subagents can't show UI");
  expect(await failure(tool(child, "read_me").execute({} as never, callContext()))).toContain(
    "Subagents can't show UI",
  );

  const primary = createGenuiTools(fakeContext());
  const guide = await tool(primary, "read_me").execute({} as never, callContext());
  const text = textOf(guide);
  expect(text).toContain("## Component catalog (36 components)");
  expect(text).toContain("CheckboxGroup");
  expect(text).toContain("setState");
  expect(genuiGuide()).toBe(text);
});

test("the guide's example spec is valid against the catalog", () => {
  const guide = genuiGuide();
  const heading = "## Spec example\n";
  const start = guide.indexOf(heading);
  expect(start).toBeGreaterThan(0);
  const end = guide.indexOf("\n\n## Component catalog", start);
  const parsed = JSON.parse(guide.slice(start + heading.length, end)) as {
    title: string;
    spec: GenuiSpec;
  };
  expect(parsed.title).toBe("Trip");
  expect(validateGenuiSpec(parsed.spec)).toEqual([]);
});

test("every agent is told it can show UI: the tools by name, every chart kind, and read_me first", () => {
  const text = TRUSTME_AGENT.instructions;
  for (const name of ["render_spec", "show_widget", "read_me"])
    expect([name, text.includes(name)]).toEqual([name, true]);
  // The kinds come from the catalog, so a chart kind added there is named without touching the prompt.
  const kinds = (
    GENUI_CATALOG.components.Chart.props.properties.variant as { enum: readonly string[] }
  ).enum;
  for (const kind of kinds) expect([kind, text.includes(kind)]).toEqual([kind, true]);
  expect(text).toMatch(/read_me[^.]*before/);
  // One short paragraph, not the catalog: the rest comes from read_me.
  expect(text.length).toBeLessThan(2400);
});

test("render_spec names every chart kind of the catalog, so a model knows hbar, scatter and radar exist", async () => {
  const render = tool(createGenuiTools(fakeContext()), "render_spec");
  const kinds = (
    GENUI_CATALOG.components.Chart.props.properties.variant as { enum: readonly string[] }
  ).enum;
  for (const kind of kinds) expect([kind, render.description.includes(kind)]).toEqual([kind, true]);
});
