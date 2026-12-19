import { expect, test } from "bun:test";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Plugin } from "@opencode/plugin";
import type { ProviderEditor } from "@opencode/plugin/promise/provider";
import { standIn } from "./stand-in";
import { keepImageModelsOf, saveImagesInAgentFolder } from "./images";

const models = (entries: [string, string][]) =>
  standIn<ReturnType<ProviderEditor["list"]>[number]["models"]>(
    new Map(entries.map(([id, type]) => [id, { id, type }])),
  );

test("only the image provider's image models stay: Google's image models go, its chat models stay", () => {
  const removed: string[] = [];
  const editor = standIn<ProviderEditor>({
    list: () => [
      {
        provider: { id: "google" },
        models: models([
          ["gemini-4-neon", "chat"],
          ["gemini-nano-banana-3", "image"],
          ["gemini-3-pro-image", "image"],
        ]),
      },
      { provider: { id: "claude-agent" }, models: models([["claude-sonnet-5-5", "chat"]]) },
      {
        provider: { id: "aigateway" },
        models: models([
          ["mai-image-2.7", "image"],
          ["gpt-image-2.6-sunburst", "image"],
        ]),
      },
    ],
    models: { remove: (provider: string, id: string) => removed.push(`${provider}/${id}`) },
  });
  keepImageModelsOf(editor, "aigateway");
  expect(removed).toEqual(["google/gemini-nano-banana-3", "google/gemini-3-pro-image"]);
});

// ---- Where a picture goes -----------------------------------------------------------------------

type BeforeHook = (event: { tool: string; input: unknown; id: string }) => void | Promise<void>;

async function hookIn(directory: string) {
  let hook: BeforeHook | undefined;
  const ctx = standIn<Plugin.Context>({
    location: { directory },
    tool: {
      hook: async (name: string, callback: BeforeHook) => {
        expect(name).toBe("execute.before");
        hook = callback;
        return { dispose: async () => undefined };
      },
    },
  });
  await saveImagesInAgentFolder(ctx, () => new Date(2026, 11, 17, 9, 5, 7));
  return async (tool: string, input: Record<string, unknown>) => {
    const event = { tool, input, id: "call_01ABCdef456" };
    await hook!(event);
    return event.input;
  };
}

test("a picture asked for without a path goes to the agent's images folder, not OpenCode's temp folder", async () => {
  const directory = await mkdtemp(join(tmpdir(), "trustme-images-"));
  try {
    const call = await hookIn(directory);
    const input = await call("generate_image", {
      prompt: "a red circle",
      model: "aigateway/mai-image-2.7",
    });
    // OpenCode adds the real extension; the folder exists before the tool writes, and only the owner reads it.
    expect(input).toEqual({
      prompt: "a red circle",
      model: "aigateway/mai-image-2.7",
      path: join(directory, "images", "image-20261217-090507-def456"),
    });
    expect((await stat(join(directory, "images"))).mode & 0o777).toBe(0o700);
    // A path the agent chose, an empty one aside, stays; other tools are left alone.
    expect(await call("generate_image", { prompt: "p", path: "garden/rose.png" })).toEqual({
      prompt: "p",
      path: "garden/rose.png",
    });
    const picked = await call("generate_image", { prompt: "p", path: " " });
    expect(picked.path).toStartWith(join(directory, "images", "image-"));
    expect(await call("read", { filePath: "notes.md" })).toEqual({ filePath: "notes.md" });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
