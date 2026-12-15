import { Plugin } from "@opencode/plugin";
import { noisePng, photoPng, screenshotPng } from "../png";

/** The same PNG for the same arguments, so long runs do not spend their time encoding. */
const encoded = new Map<string, Buffer>();
function image(
  kind: "photo" | "noise" | "screenshot",
  width: number,
  height: number,
  seed: number,
) {
  const id = JSON.stringify([kind, width, height, seed]);
  let png = encoded.get(id);
  if (!png) {
    const encode = { photo: photoPng, noise: noisePng, screenshot: screenshotPng }[kind];
    png = encode(width, height, seed);
    encoded.set(id, png);
  }
  return png;
}

/**
 * A tool that returns an image: a screenshot-like PNG, noise that no resizer shrinks, or a photo
 * that JPEG shrinks. Photos cycle through 6 seeds. It is a direct tool, outside Code Mode, so
 * Claude Code can call it as mcp__opencode__shot.
 */
export default Plugin.define({
  id: "image-tool",
  async setup(ctx) {
    let count = 0;
    await ctx.tool.transform((editor) => {
      editor.add({
        name: "shot",
        description: "Take a screenshot.",
        input: { type: "object", additionalProperties: true },
        options: { codemode: false },
        async execute(input: unknown) {
          const {
            width = 1800,
            height = 320,
            noise = false,
            photo = false,
          } = (input ?? {}) as {
            width?: number;
            height?: number;
            noise?: boolean;
            photo?: boolean;
          };
          const shot = ++count;
          const png = photo
            ? image("photo", width, height, shot % 6)
            : image(noise ? "noise" : "screenshot", width, height, shot);
          return {
            content: [
              { type: "text", text: `shot ${shot}` },
              {
                type: "file",
                uri: `data:image/png;base64,${png.toString("base64")}`,
                mime: "image/png",
                name: `shot-${shot}.png`,
              },
            ],
          };
        },
      });
    });
  },
});
