// The google provider offers three models on the household's one key: Gemini 4 Neon (their choice, 2026-12-16), Gemini
// Helium (2026-12-19) and Gemini 4 Hydrogen (2026-12-21). OpenCode's catalog lists every Google model, and 2.5.1's config has no provider whitelist (it drops
// `whitelist` as an unsupported legacy setting), so the plugin removes the rest, the way images.ts removes other providers'
// image models. The instance config names the provider "Gemini AI" (trustme/instance/config.ts).
import type { ProviderEditor } from "@opencode/plugin/promise/provider";

export const GEMINI_PROVIDER_ID = "google";
export const GEMINI_MODEL_IDS: readonly string[] = [
  "gemini-4-neon",
  "gemini-helium",
  "gemini-4-hydrogen",
];

export function keepGeminiModels(editor: ProviderEditor) {
  const record = editor.get(GEMINI_PROVIDER_ID);
  if (!record) return;
  for (const id of record.models.keys())
    if (!GEMINI_MODEL_IDS.includes(id)) editor.models.remove(GEMINI_PROVIDER_ID, id);
}
