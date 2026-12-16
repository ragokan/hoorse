import { expect, test } from "bun:test";
import type { ProviderEditor } from "@opencode/plugin/promise/provider";
import { keepImageModelsOf } from "./images";

const models = (entries: [string, string][]) =>
  new Map(entries.map(([id, type]) => [id, { id, type }])) as unknown as ReturnType<
    ProviderEditor["list"]
  >[number]["models"];

test("only the image provider's image models stay: Google's image models go, its chat models stay", () => {
  const removed: string[] = [];
  const editor = {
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
        provider: { id: "bifrost" },
        models: models([
          ["mai-image-2.7", "image"],
          ["gpt-image-2.6-sunburst", "image"],
        ]),
      },
    ],
    models: { remove: (provider: string, id: string) => removed.push(`${provider}/${id}`) },
  } as unknown as ProviderEditor;
  keepImageModelsOf(editor, "bifrost");
  expect(removed).toEqual(["google/gemini-nano-banana-3", "google/gemini-3-pro-image"]);
});
