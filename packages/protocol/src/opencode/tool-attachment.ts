const rasterMimes = ["image/png", "image/jpeg", "image/webp", "image/gif"] as const;
type RasterMime = (typeof rasterMimes)[number];

export type ToolResultAttachment =
  | { kind: "image"; mime: RasterMime; uri: string; name?: string }
  | { kind: "unavailable"; name?: string };

export const MAX_TOOL_INLINE_IMAGE_BYTES = 20_000_000;
export const MAX_TOOL_INLINE_TOTAL_BYTES = 32_000_000;
export const MAX_OPENCODE_RESPONSE_BYTES = 8 * 1024 * 1024;

export function inlineImageByteLength(uri: string) {
  const length = uri.length - uri.indexOf(",") - 1;
  let padding = 0;
  if (uri.endsWith("==")) padding = 2;
  else if (uri.endsWith("=")) padding = 1;
  return Math.max(0, Math.floor((length * 3) / 4) - padding);
}

function unavailableImage(text: unknown): ToolResultAttachment | undefined {
  if (typeof text !== "string") return undefined;
  const marker = text.trim();
  const prefix = "[media unavailable: ";
  if (!marker.startsWith(prefix) || !marker.endsWith("]")) return undefined;
  const body = marker.slice(prefix.length, -1).trim();
  const separator = body.endsWith(")") ? body.lastIndexOf(" (") : -1;
  const mime = (separator < 0 ? body : body.slice(separator + 2, -1)).trim().toLowerCase();
  if (!mime.startsWith("image/")) return undefined;
  const name = separator < 0 ? undefined : fileName(body.slice(0, separator).trim());
  return { kind: "unavailable", name };
}

function fileName(name: string) {
  return name.split(/[/\\]/).findLast(Boolean);
}

export function toolResultAttachment(value: unknown): ToolResultAttachment | undefined {
  if (!value || typeof value !== "object" || !("type" in value)) return undefined;
  if (value.type === "text") return unavailableImage("text" in value ? value.text : undefined);
  if (value.type !== "file") return undefined;
  if (!("mime" in value) || typeof value.mime !== "string" || !("uri" in value)) return undefined;
  const mime = value.mime.toLowerCase();
  const { uri } = value;
  if (typeof uri !== "string" || !uri) return undefined;
  const header = `data:${mime};base64,`;
  if (!/^media:[a-f0-9]{64}$/.test(uri) && uri.slice(0, header.length).toLowerCase() !== header)
    return undefined;
  const name = "name" in value && typeof value.name === "string" ? fileName(value.name) : undefined;
  const rasterMime = rasterMimes.find((candidate) => candidate === mime);
  if (!rasterMime) return undefined;
  return { kind: "image", mime: rasterMime, uri, name };
}
