// Image models: only the image provider's (trustme/instance/config.ts, the host's model gateway). OpenCode's catalog gives
// Neon's Google provider image models too, and generate_image sends an edit to the first image model that takes images
// when the default one doesn't, so they would take edits and bill the Google key.
import type { ProviderEditor } from "@opencode/plugin/promise/provider";

/** Removes every image model that isn't the image provider's. */
export function keepImageModelsOf(editor: ProviderEditor, imageProvider: string) {
  for (const { provider, models } of editor.list()) {
    if (provider.id === imageProvider) continue;
    for (const [id, model] of models)
      if (model.type === "image") editor.models.remove(provider.id, id);
  }
}
