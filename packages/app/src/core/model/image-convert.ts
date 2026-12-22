import { Image, OffscreenCanvas } from "nsh";

/**
 * `bytes`, an image of `mimeType`, as a PNG at most `maxEdge` pixels on its longer side: decoded by the platform
 * (ImageIO on macOS and iOS, BitmapFactory on Android) and drawn on an offscreen canvas. Rejects when this device
 * cannot decode it.
 */
export async function convertImageToPng(bytes: Uint8Array, mimeType: string, maxEdge: number): Promise<Uint8Array> {
  // Not a `blob:` URL: the canvas of macOS and iOS cannot load one, and draws nothing.
  const url = `data:${mimeType};base64,${Buffer.from(bytes).toString("base64")}`;
  const { width, height } = await Image.getSize(url);
  const scale = Math.min(1, maxEdge / Math.max(width, height));
  const size = [Math.max(1, Math.round(width * scale)), Math.max(1, Math.round(height * scale))] as const;
  const render = async (image?: string) => {
    const canvas = new OffscreenCanvas(...size);
    const context = canvas.getContext("2d");
    if (image) context.drawImage(image, 0, 0, ...size);
    return Buffer.from(await (await canvas.convertToBlob({ scale: 1 })).arrayBuffer());
  };
  // A canvas leaves out an image it cannot load and says nothing, so an empty picture is a failed one.
  const [png, empty] = await Promise.all([render(url), render()]);
  if (png.length === empty.length && png.every((byte, at) => byte === empty[at])) throw new Error("The image could not be decoded.");
  return new Uint8Array(png);
}
