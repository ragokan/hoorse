import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import * as fs from "node:fs/promises";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Plugin } from "@opencode/plugin";
import type { ToolContext } from "@opencode/plugin/promise/tool";
import { toolResultAttachment } from "../../../packages/protocol/src/opencode/tool-attachment";
import { standIn } from "./stand-in";
import { createShowImageTool, MAX_SHOWN_IMAGES, type ShownImage } from "./show-image";

// A 1 × 1 PNG, and a GIF header that says 3 × 2.
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
  "base64",
);
const GIF = Buffer.from([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 3, 0, 2, 0, 0, 0, 0, 0x3b]);

let base: string;
let folder: string;
beforeEach(async () => {
  base = await mkdtemp(join(tmpdir(), "trustme-show-image-"));
  folder = join(base, "agent");
  await mkdir(join(folder, "images"), { recursive: true });
  await writeFile(join(folder, "images", "daisy.png"), PNG);
  await writeFile(join(folder, "cat.gif"), GIF);
  await writeFile(join(folder, "notes.png"), "not a picture");
  await writeFile(join(base, "outside.png"), PNG);
  await symlink(join(base, "outside.png"), join(folder, "images", "link.png"));
  // What an agent's shell could plant: a picture's name pointing at a private key, and a folder pointing at photos elsewhere.
  await mkdir(join(base, ".ssh"));
  await writeFile(join(base, ".ssh", "id_ed25519"), "-----BEGIN OPENSSH PRIVATE KEY-----\n");
  await symlink(join(base, ".ssh", "id_ed25519"), join(folder, "images", "x.png"));
  await mkdir(join(base, "photos"));
  await writeFile(join(base, "photos", "beach.png"), PNG);
  await symlink(join(base, "photos"), join(folder, "images", "trip"));
});
afterEach(() => rm(base, { recursive: true, force: true }));

const context = standIn<ToolContext>({ sessionID: "ses_alex" });
function tool(parentID?: string) {
  return createShowImageTool(
    standIn<Plugin.Context>({
      location: { directory: folder },
      session: { get: async () => ({ id: "ses_alex", parentID }) },
    }),
  );
}
interface Result {
  content: { type: string; text?: string; uri?: string; mime?: string; name?: string }[];
  metadata: { images: ShownImage[]; caption?: string };
}
const show = async (input: unknown, parentID?: string): Promise<Result> => {
  const shown: Result = JSON.parse(JSON.stringify(await tool(parentID).execute(input, context)));
  return shown;
};

test("pictures in the agent's folder come back as files the app draws, with their sizes and the caption", async () => {
  const result = await show({
    paths: ["images/daisy.png", join(folder, "cat.gif")],
    caption: "  A daisy and the cat  ",
  });
  const [text, ...files] = result.content;
  expect(text?.type).toBe("text");
  expect(text?.text).toContain("images/daisy.png, cat.gif");
  expect(text?.text).toContain("don't write file paths");
  expect(files.map((file) => toolResultAttachment(file))).toEqual([
    {
      kind: "image",
      mime: "image/png",
      uri: `data:image/png;base64,${PNG.toString("base64")}`,
      name: "daisy.png",
    },
    {
      kind: "image",
      mime: "image/gif",
      uri: `data:image/gif;base64,${GIF.toString("base64")}`,
      name: "cat.gif",
    },
  ]);
  expect(result.metadata).toEqual({
    images: [
      {
        path: join("images", "daisy.png"),
        mime: "image/png",
        bytes: PNG.byteLength,
        width: 1,
        height: 1,
      },
      { path: "cat.gif", mime: "image/gif", bytes: GIF.byteLength, width: 3, height: 2 },
    ],
    caption: "A daisy and the cat",
  });
});

test("a path outside the agent's folder is refused with a plain reason, through .., an absolute path or a symlink", async () => {
  for (const path of [
    "../outside.png",
    "../missing.png",
    join(base, "outside.png"),
    "images/link.png",
    "images/x.png",
    "images/trip/beach.png",
    "/etc/hosts",
  ])
    await expect(show({ paths: [path] })).rejects.toThrow(
      `${path} is outside this agent's folder. Only pictures in the agent's folder can be shown.`,
    );
  // One bad path refuses the whole call: nothing is shown.
  await expect(show({ paths: ["images/daisy.png", "../outside.png"] })).rejects.toThrow(
    "outside this agent's folder",
  );
});

test("a picture swapped for a link after its path was checked is refused, not followed", async () => {
  const realpath = fs.realpath;
  const daisy = join(folder, "images", "daisy.png");
  // The swap lands right after the tool resolves the picture's path, before it opens the file.
  let swapped = false;
  const swapAfter = async (path: string) => {
    const real = await realpath(path);
    // The temporary folder's real path can differ (/var is /private/var on a Mac).
    if (!real.endsWith(join("agent", "images", "daisy.png")) || swapped) return real;
    swapped = true;
    await rm(daisy);
    await symlink(join(base, "photos", "beach.png"), daisy);
    return real;
  };
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- spyOn wants every overload of fs.realpath; the swap answers the string one the tool calls
  const swap = spyOn(fs, "realpath").mockImplementation(swapAfter as typeof fs.realpath);
  try {
    await expect(show({ paths: ["images/daisy.png"] })).rejects.toThrow(
      "images/daisy.png is outside this agent's folder.",
    );
    expect(swapped).toBe(true);
  } finally {
    swap.mockRestore();
  }
});

test("missing files, folders, non-pictures, subagents and bad input are refused", async () => {
  await expect(show({ paths: ["images/rose.png"] })).rejects.toThrow(
    "There is no picture at images/rose.png.",
  );
  await expect(show({ paths: ["images"] })).rejects.toThrow("images is not a file.");
  await expect(show({ paths: ["notes.png"] })).rejects.toThrow(
    "notes.png is not a PNG, JPEG, GIF or WebP picture.",
  );
  await expect(show({ paths: ["images/daisy.png"] }, "ses_parent")).rejects.toThrow(
    "Subagents can't show pictures",
  );
  await expect(show({ paths: [] })).rejects.toThrow(
    `paths must list 1 to ${MAX_SHOWN_IMAGES} pictures`,
  );
  await expect(show({ paths: Array(MAX_SHOWN_IMAGES + 1).fill("cat.gif") })).rejects.toThrow(
    "paths must list",
  );
  await expect(show({ paths: [" "] })).rejects.toThrow("each path must be a file name");
  await expect(show({ paths: ["cat.gif"], caption: "x".repeat(201) })).rejects.toThrow(
    "caption must be text",
  );
});
