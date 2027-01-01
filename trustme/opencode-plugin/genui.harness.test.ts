import { expect, test } from "bun:test";
import { pathToFileURL } from "node:url";
import { awaitActivePlugins, startOpenCode } from "../../test-utils/opencode";
import { startFakeModel } from "../../test-utils/opencode-model";
import type { GenuiSpec } from "../../packages/protocol/src/trustme/genui";

const plugin = pathToFileURL(import.meta.dir).href;

const SPEC: GenuiSpec = {
  root: "card",
  elements: {
    card: { type: "Card", children: ["title", "done"] },
    title: { type: "Header", props: { text: "Packing list" } },
    done: {
      type: "Checkbox",
      props: { label: "Passport", defaultChecked: { $bindState: "/packed" } },
    },
  },
  state: { packed: false },
};

test("the plugin offers the four GenUI tools and the fake model's calls are stored for the app to replay", async () => {
  const model = startFakeModel({
    turns: [
      // Turn 1: draw a spec, then patch it under the same title.
      {
        toolCalls: [
          { name: "render_spec", args: { title: "Packing", spec: SPEC } },
          {
            name: "render_spec",
            args: {
              title: "Packing",
              patches: [
                { op: "replace", path: "/elements/title/props/text", value: "Trip packing" },
              ],
            },
          },
        ],
      },
      // Turn 2: a widget, then an edit of it.
      {
        toolCalls: [
          { name: "show_widget", args: { title: "Total", html: "<p>Total: 10</p>" } },
          { name: "edit_widget", args: { title: "Total", edits: [{ old: "10", new: "12" }] } },
        ],
      },
      // Turn 3: read_me returns the guide.
      { toolCalls: [{ name: "read_me", args: {} }] },
      { text: "Done." },
    ],
  });
  try {
    const service = await startOpenCode({ config: model.config, plugins: [plugin] });
    try {
      const location = { directory: service.directory };
      const session = await service.client.session.create({ location });
      await awaitActivePlugins(service, "trustme");
      await service.client.session.prompt({ sessionID: session.id, text: "Pack for the trip." });
      await service.client.experimental.session.wait({ sessionID: session.id });
      await service.client.session.prompt({
        sessionID: session.id,
        text: "Make a calculator and read the guide.",
      });
      await service.client.experimental.session.wait({ sessionID: session.id });

      const context = await service.client.session.context({ sessionID: session.id });
      const assistant = context.filter((message) => message.type === "assistant");
      const toolParts: {
        type: "tool";
        id: string;
        name: string;
        state: {
          status: string;
          input?: Record<string, unknown>;
          content?: { type: string; text?: string }[];
        };
      }[] = JSON.parse(
        JSON.stringify(
          assistant.flatMap((message) => message.content.filter((part) => part.type === "tool")),
        ),
      );
      const names = toolParts.map((part) => part.name);
      expect(names).toEqual([
        "render_spec",
        "render_spec",
        "show_widget",
        "edit_widget",
        "read_me",
      ]);
      for (const part of toolParts) expect(part.state.status).toBe("completed");

      // The calls are stored inputs, so the app replays the patch and the edit without any server state.
      expect(toolParts[0].state.input).toEqual({ title: "Packing", spec: SPEC });
      expect(toolParts[1].state.input).toEqual({
        title: "Packing",
        patches: [{ op: "replace", path: "/elements/title/props/text", value: "Trip packing" }],
      });
      expect(toolParts[2].state.input).toEqual({ title: "Total", html: "<p>Total: 10</p>" });
      expect(toolParts[3].state.input).toEqual({
        title: "Total",
        edits: [{ old: "10", new: "12" }],
      });
      expect(JSON.stringify(toolParts[4].state.content)).toContain(
        "## Component catalog (36 components)",
      );
      expect(JSON.stringify(toolParts[0].state.content)).toContain("Shown to the person");

      // The tools are direct, not Code Mode, and visible to the model.
      const primary = model.requests.find((request) => request.kind === "primary");
      const offered = JSON.stringify(primary?.body);
      expect(offered).toContain("render_spec");
      expect(offered).toContain("show_widget");
      expect(offered).toContain("edit_widget");
      expect(offered).toContain("read_me");
    } finally {
      await service.stop();
    }
  } finally {
    await model.stop();
  }
}, 120_000);

test("a bad spec is refused with feedback the model can fix from, and the stored call is failed", async () => {
  const model = startFakeModel({
    turns: [
      {
        toolCalls: [
          {
            name: "render_spec",
            args: {
              title: "Bad",
              spec: { root: "a", elements: { a: { type: "Header", props: {} } } },
            },
          },
        ],
      },
      { text: "Fixed next time." },
    ],
  });
  try {
    const service = await startOpenCode({ config: model.config, plugins: [plugin] });
    try {
      const location = { directory: service.directory };
      const session = await service.client.session.create({ location });
      await awaitActivePlugins(service, "trustme");
      await service.client.session.prompt({ sessionID: session.id, text: "Draw a card." });
      await service.client.experimental.session.wait({ sessionID: session.id });
      const context = await service.client.session.context({ sessionID: session.id });
      const assistant: {
        content: { type: string; name?: string; state?: { status?: string; content?: unknown } }[];
      } = JSON.parse(JSON.stringify(context.find((message) => message.type === "assistant")));
      const part = assistant.content.find(
        (entry) => entry.type === "tool" && entry.name === "render_spec",
      );
      expect(part?.state?.status).toBe("error");
      expect(JSON.stringify(part)).toContain("elements.a.props.text: missing required prop");
      // The second request carries the refusal back to the model.
      const second = model.requests.filter((request) => request.kind === "primary")[1];
      expect(JSON.stringify(second?.body)).toContain("missing required prop");
    } finally {
      await service.stop();
    }
  } finally {
    await model.stop();
  }
}, 120_000);
