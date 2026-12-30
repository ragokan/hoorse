import fs from "fs/promises";
import { Image, OffscreenCanvas } from "nsh";
import process from "process";

/**
 * `bytes`, an image of `mimeType`, as a PNG at most `maxEdge` pixels on its longer side: decoded by the platform
 * (ImageIO on macOS and iOS, BitmapFactory on Android) and drawn on an offscreen canvas. Rejects when this device
 * cannot decode it.
 */
export async function convertImageToPng(bytes: Uint8Array, mimeType: string, maxEdge: number): Promise<Uint8Array> {
  const { dataDir } = process;
  // The web has no data folder, and its canvas draws a `data:` URI.
  if (!dataDir) return drawAsPng(`data:${mimeType};base64,${Buffer.from(bytes).toString("base64")}`, maxEdge);
  // Drawn from a file: the canvas of macOS draws nothing from a `blob:` URI, and takes seconds for a large `data:` URI
  // where a file takes under 100 ms. The name is new each time: NSH keeps decoded images by path.
  const file = `${dataDir}/converting-${crypto.randomUUID()}`;
  try {
    await fs.writeFile(file, bytes);
    return await drawAsPng(file, maxEdge);
  } finally {
    await fs.unlink(file).catch(() => {});
  }
}

async function drawAsPng(uri: string, maxEdge: number): Promise<Uint8Array> {
  const { width, height } = await Image.getSize(uri);
  const scale = Math.min(1, maxEdge / Math.max(width, height));
  const size = [Math.max(1, Math.round(width * scale)), Math.max(1, Math.round(height * scale))] as const;
  const render = async (image?: string) => {
    const canvas = new OffscreenCanvas(...size);
    const context = canvas.getContext("2d");
    if (image) context.drawImage(image, 0, 0, ...size);
    return new Uint8Array(await (await canvas.convertToBlob({ scale: 1 })).arrayBuffer());
  };
  // A canvas leaves out an image it cannot load and says nothing, so an empty picture is a failed one.
  const [png, empty] = await Promise.all([render(uri), render()]);
  if (png.length === empty.length && png.every((byte, at) => byte === empty[at])) throw new Error("The image could not be decoded.");
  return png;
}
