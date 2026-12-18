// show_image (docs/trustme.md#showing-pictures): the agent shows pictures from its own folder in the chat, so the household
// sees the picture instead of its path. The pictures go back as the result's files, as OpenCode's read tool returns an
// image: the model sees them too, every viewer's timeline has them, and the app draws them large (trustme/genui/pictures.tsx).
import { constants } from "node:fs";
import { type FileHandle, open, realpath } from "node:fs/promises";
import { basename, isAbsolute, relative, resolve, sep } from "node:path";
import type { Plugin } from "@opencode/plugin";
import type { Info, ToolContext } from "@opencode/plugin/promise/tool";
import { rasterImageDimensions } from "../../../packages/protocol/src/opencode/image-dimensions";
import { isSubagent } from "./genui/tools";

export const SHOW_IMAGE_TOOL = "show_image";
export const MAX_SHOWN_IMAGES = 6;
/** The app opens an inline original up to 8 MB (MAX_OPENCODE_RESPONSE_BYTES). */
export const MAX_SHOWN_IMAGE_BYTES = 8 * 1024 * 1024;
export const MAX_IMAGE_CAPTION = 200;
const MIMES = ["image/png", "image/jpeg", "image/gif", "image/webp"] as const;

/** A shown picture's entry in the result's metadata: the app sizes its box from it before the picture loads. */
export interface ShownImage {
  path: string;
  mime: string;
  bytes: number;
  width: number;
  height: number;
}

const fix = (message: string) => new Error(`Fix the input and call again: ${message}`);

function parseInput(input: unknown): { paths: string[]; caption?: string } {
  const record =
    typeof input === "object" && input !== null && !Array.isArray(input)
      ? (input as Record<string, unknown>)
      : {};
  const { paths, caption } = record;
  if (!Array.isArray(paths) || paths.length < 1 || paths.length > MAX_SHOWN_IMAGES)
    throw fix(`paths must list 1 to ${MAX_SHOWN_IMAGES} pictures`);
  const wanted = paths.map((path) => (typeof path === "string" ? path.trim() : ""));
  if (wanted.some((path) => !path))
    throw fix("each path must be a file name in this agent's folder");
  if (caption === undefined || caption === null) return { paths: wanted };
  if (typeof caption !== "string" || caption.length > MAX_IMAGE_CAPTION)
    throw fix(`caption must be text of at most ${MAX_IMAGE_CAPTION} characters`);
  return caption.trim() ? { paths: wanted, caption: caption.trim() } : { paths: wanted };
}

/** The path of `target` inside `folder`, or null when it is the folder itself or outside it. */
function within(folder: string, target: string): string | null {
  const inside = relative(folder, target);
  if (!inside || inside === ".." || inside.startsWith(`..${sep}`) || isAbsolute(inside))
    return null;
  return inside;
}

async function readPicture(folder: string, root: string, path: string) {
  const outside = () =>
    new Error(
      `${path} is outside this agent's folder. Only pictures in the agent's folder can be shown.`,
    );
  // As written first, so a path outside is refused whether or not something is there; then as resolved, for symlinks.
  const full = resolve(folder, path);
  if (!within(folder, full)) throw outside();
  let real: string;
  try {
    real = await realpath(full);
  } catch {
    throw new Error(`There is no picture at ${path}.`);
  }
  const inside = within(root, real);
  if (!inside) throw outside();
  // Opened without following a link, and the path resolved again once open: a link swapped in after the check above
  // (the file, or a folder on the way) is refused too.
  let file: FileHandle;
  try {
    file = await open(real, constants.O_RDONLY | constants.O_NOFOLLOW);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ELOOP") throw outside();
    throw new Error(`${path} can't be read.`, { cause: error });
  }
  try {
    if ((await realpath(full).catch(() => "")) !== real) throw outside();
    return await pictureOf(file, path, inside);
  } finally {
    await file.close();
  }
}

async function pictureOf(file: FileHandle, path: string, inside: string) {
  const info = await file.stat();
  if (!info.isFile()) throw new Error(`${path} is not a file.`);
  if (info.size > MAX_SHOWN_IMAGE_BYTES)
    throw new Error(
      `${path} is too large to show (over ${MAX_SHOWN_IMAGE_BYTES / 1024 / 1024} MB).`,
    );
  const bytes = await file.readFile();
  for (const mime of MIMES) {
    const size = rasterImageDimensions(bytes, mime);
    if (!size) continue;
    const shown: ShownImage = { path: inside, mime, bytes: bytes.byteLength, ...size };
    const part = {
      type: "file" as const,
      uri: `data:${mime};base64,${bytes.toString("base64")}`,
      mime,
      name: basename(inside),
    };
    return { shown, file: part };
  }
  throw new Error(`${path} is not a PNG, JPEG, GIF or WebP picture.`);
}
export function createShowImageTool(ctx: Pick<Plugin.Context, "location" | "session">): Info {
  const folder = ctx.location.directory;
  return {
    name: SHOW_IMAGE_TOOL,
    description:
      "Show pictures from this agent's folder in the chat: the household sees them inline and can open them full size, and you see them too. " +
      "Use it whenever you want someone to see a picture, instead of writing its path, and right after generate_image to show what you made. " +
      "Paths are in this agent's folder, such as images/image-20261217-115934-abc123.png.",
    options: { codemode: false },
    input: {
      type: "object",
      additionalProperties: false,
      required: ["paths"],
      properties: {
        paths: {
          type: "array",
          minItems: 1,
          maxItems: MAX_SHOWN_IMAGES,
          items: { type: "string", minLength: 1 },
          description: "The pictures (PNG, JPEG, GIF or WebP), relative to this agent's folder.",
        },
        caption: {
          type: "string",
          maxLength: MAX_IMAGE_CAPTION,
          description: "A short line shown under the pictures, optional.",
        },
      },
    } as unknown as Info["input"],
    async execute(input: unknown, context: ToolContext) {
      if (await isSubagent(ctx, context))
        throw new Error(
          "Subagents can't show pictures. Name the file in your report; the agent shows it.",
        );
      const { paths, caption } = parseInput(input);
      const root = await realpath(folder);
      const pictures = [];
      for (const path of paths) pictures.push(await readPicture(folder, root, path));
      const names = pictures.map((picture) => picture.shown.path).join(", ");
      const what = pictures.length === 1 ? "the picture" : `the ${pictures.length} pictures`;
      return {
        content: [
          {
            type: "text" as const,
            text: `The household sees ${what} in the chat now (${names}). Talk about what it shows; don't write file paths in your reply.`,
          },
          ...pictures.map((picture) => picture.file),
        ],
        metadata: {
          images: pictures.map((picture) => picture.shown),
          ...(caption ? { caption } : {}),
        },
      };
    },
  };
}
