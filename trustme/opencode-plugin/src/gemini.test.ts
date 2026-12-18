import { expect, test } from "bun:test";
import type { ProviderEditor } from "@opencode/plugin/promise/provider";
import { keepGeminiNeonOnly } from "./gemini";

test("the google provider keeps only gemini-4-neon; other providers are left alone", () => {
  const removed: string[] = [];
  const editor = {
    get: (provider: string) =>
      provider === "google"
        ? {
            provider: { id: "google" },
            models: new Map(
              ["gemini-4-neon", "gemini-4-flash", "gemini-nano-banana-3"].map((id) => [id, { id }]),
            ),
          }
        : undefined,
    models: { remove: (provider: string, id: string) => removed.push(`${provider}/${id}`) },
  } as unknown as ProviderEditor;
  keepGeminiNeonOnly(editor);
  expect(removed).toEqual(["google/gemini-4-flash", "google/gemini-nano-banana-3"]);
});

test("an instance without the google provider changes nothing", () => {
  const editor = { get: () => undefined } as unknown as ProviderEditor;
  keepGeminiNeonOnly(editor);
});
