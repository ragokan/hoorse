// Image models: only the image provider's (trustme/instance/config.ts, the host's model gateway). OpenCode's catalog gives
// the Google provider's image models too, and generate_image sends an edit to the first image model that takes images
// when the default one doesn't, so they would take edits and bill the Google key.
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { Plugin } from "@opencode/plugin";
import type { ProviderEditor } from "@opencode/plugin/promise/provider";

/** Removes every image model that isn't the image provider's. */
export function keepImageModelsOf(editor: ProviderEditor, imageProvider: string) {
  for (const { provider, models } of editor.list()) {
    if (provider.id === imageProvider) continue;
    for (const [id, model] of models)
      if (model.type === "image") editor.models.remove(provider.id, id);
  }
}

/** OpenCode's tool that draws and edits pictures. */
const IMAGE_TOOL = "generate_image";
const IMAGE_FOLDER = "images";

const two = (value: number) => String(value).padStart(2, "0");
const stamp = (at: Date) =>
  `${at.getFullYear()}${two(at.getMonth() + 1)}${two(at.getDate())}-${two(at.getHours())}${two(at.getMinutes())}${two(at.getSeconds())}`;

/**
 * A picture the agent asks for without a path goes to <agent folder>/images/, named by time and call (OpenCode adds the
 * extension). OpenCode would put it in its temp folder: looking at it then asks the household for access outside the
 * agent's folder, and temp cleanup deletes it while the chats and memories that mention it stay.
 */
export function saveImagesInAgentFolder(
  ctx: Pick<Plugin.Context, "location" | "tool">,
  now: () => Date = () => new Date(),
) {
  const folder = join(ctx.location.directory, IMAGE_FOLDER);
  return ctx.tool.hook("execute.before", (event) => {
    if (event.tool !== IMAGE_TOOL) return;
    const input = event.input;
    if (input === null || typeof input !== "object" || Array.isArray(input)) return;
    const path = (input as Record<string, unknown>).path;
    if (typeof path === "string" && path.trim()) return;
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    event.input = { ...input, path: join(folder, `image-${stamp(now())}-${event.id.slice(-6)}`) };
  });
}
