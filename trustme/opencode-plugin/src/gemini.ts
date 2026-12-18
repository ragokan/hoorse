// The google provider offers one model, Gemini 4 Neon (the household's choice, 2026-12-16). OpenCode's catalog lists every
// Google model, and 2.5.1's config has no provider whitelist (it drops `whitelist` as an unsupported legacy setting), so the
// plugin removes the rest, the way images.ts removes other providers' image models. The provider's name, "Gemini AI",
// comes from the instance config (trustme/instance/config.ts): a plugin transform runs before the config's name applies.
import type { ProviderEditor } from "@opencode/plugin/promise/provider";

export const GEMINI_PROVIDER_ID = "google";
export const GEMINI_MODEL_ID = "gemini-4-neon";

export function keepGeminiNeonOnly(editor: ProviderEditor) {
  const record = editor.get(GEMINI_PROVIDER_ID);
  if (!record) return;
  for (const id of record.models.keys())
    if (id !== GEMINI_MODEL_ID) editor.models.remove(GEMINI_PROVIDER_ID, id);
}
