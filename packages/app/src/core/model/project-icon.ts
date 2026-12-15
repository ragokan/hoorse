// Project icon upload and URL import validate the actual bytes. PNG, JPEG, GIF, WebP and ICO
// must be square, at most 1024×1024 and at most 512 KB.
import { rasterImageDimensions } from "@hoorse/protocol/opencode/image-dimensions";

export const MAX_ICON_BYTES = 512 * 1024;
const MAX_HTML_BYTES = 512 * 1024;
const MAX_ICON_CANDIDATES = 8;

const u16le = (bytes: Uint8Array, at: number) => bytes[at]! | (bytes[at + 1]! << 8);
const ascii = (bytes: Uint8Array, start: number, end: number) =>
  String.fromCharCode(...bytes.subarray(start, Math.min(end, bytes.length)));

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

/** The image type of `bytes` by its signature, or null (icon-validation.ts `detectMimeType`). */
export function detectIconMimeType(bytes: Uint8Array): string | null {
  if (bytes.length >= 8 && PNG_SIGNATURE.every((byte, at) => bytes[at] === byte)) return "image/png";
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  const header = ascii(bytes, 0, 6);
  if (header === "GIF87a" || header === "GIF89a") return "image/gif";
  if (ascii(bytes, 0, 4) === "RIFF" && ascii(bytes, 8, 12) === "WEBP") return "image/webp";
  if (bytes.length >= 22 && u16le(bytes, 0) === 0 && u16le(bytes, 2) === 1 && u16le(bytes, 4) > 0) return "image/x-icon";
  return null;
}

function base64(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("base64");
}

/**
 * Checks an icon upload: 1 byte to 512 KB, a PNG, JPEG,
 * GIF, WebP or ICO by its bytes, square and at most 1024×1024. Resolves its base64 and type; throws
 * "Icon must be 512 KB or smaller", "Unsupported or invalid icon file", or "Icon must be a square
 * image up to 1024×1024".
 */
export function validateProjectIcon(bytes: Uint8Array): { data: string; mimeType: string } {
  if (bytes.length === 0 || bytes.length > MAX_ICON_BYTES) throw new Error("Icon must be 512 KB or smaller");
  const mimeType = detectIconMimeType(bytes);
  if (!mimeType) throw new Error("Unsupported or invalid icon file");
  // ICO files are typically square: trust them.
  const size = mimeType === "image/x-icon" ? { width: 1, height: 1 } : rasterImageDimensions(bytes, mimeType);
  if (!size || size.width <= 0 || size.width !== size.height || size.width > 1024)
    throw new Error("Icon must be a square image up to 1024×1024");
  return { data: base64(bytes), mimeType };
}

/** What `importProjectIconFromUrl` reads of a response (a `fetch` Response has it). */
export interface IconResponse {
  ok: boolean;
  status: number;
  headers: { get(name: string): string | null };
  arrayBuffer(): Promise<ArrayBuffer>;
}

export type FetchIcon = (input: URL) => Promise<IconResponse>;

/** The project override an imported icon sets (`projects.update { icon: { override } }`). */
export interface ProjectIconUpload {
  override: string;
}

function parseHttpUrl(value: string): URL {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error("Enter a valid website or image URL");
  }
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password)
    throw new Error("URL must use HTTP or HTTPS without credentials");
  return url;
}

async function fetchOk(fetchIcon: FetchIcon, url: URL): Promise<IconResponse> {
  const response = await fetchIcon(url);
  if (!response.ok) throw new Error(`Download failed (${response.status})`);
  return response;
}

async function readBytes(response: IconResponse, maxBytes: number): Promise<Uint8Array> {
  const declaredLength = Number(response.headers.get("content-length"));
  if (Number.isFinite(declaredLength) && declaredLength > maxBytes) throw new Error("Icon must be 512 KB or smaller");
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (bytes.length > maxBytes) throw new Error("Icon must be 512 KB or smaller");
  return bytes;
}

function tagAttribute(tag: string, name: string): string | null {
  const match = tag.match(new RegExp(`\\b${name}\\s*=\\s*["']([^"']+)["']`, "i"));
  return match?.[1]?.trim() || null;
}

/** The page's declared icons (not SVG), then `/favicon.ico`; at most 8. */
function iconCandidates(html: string, pageUrl: URL): URL[] {
  const candidates: URL[] = [];
  for (const tag of html.match(/<link\b[^>]*>/gi) ?? []) {
    const rel = tagAttribute(tag, "rel")?.toLowerCase() ?? "";
    const href = tagAttribute(tag, "href");
    const type = tagAttribute(tag, "type")?.toLowerCase() ?? "";
    if (!href || !rel.includes("icon") || type.includes("svg") || href.endsWith(".svg")) continue;
    try {
      candidates.push(new URL(href, pageUrl));
    } catch {
      // Try the next declared icon and then the conventional fallback.
    }
  }
  candidates.push(new URL("/favicon.ico", pageUrl));
  return candidates.slice(0, MAX_ICON_CANDIDATES);
}

function iconUpload(bytes: Uint8Array): ProjectIconUpload {
  const icon = validateProjectIcon(bytes);
  return { override: `data:${icon.mimeType};base64,${icon.data}` };
}

const defaultFetch: FetchIcon = (input) => fetch(input.toString());

/**
 * Imports a project icon from a website or an image URL on this device: an image is checked as is;
 * a page's declared icons (then `/favicon.ico`) are tried in turn, the last failure thrown. HTTP(S)
 * only, without credentials. Resolves the override to save with `projects.update`.
 */
export async function importProjectIconFromUrl(value: string, fetchIcon: FetchIcon = defaultFetch): Promise<ProjectIconUpload> {
  const url = parseHttpUrl(value.trim());
  const response = await fetchOk(fetchIcon, url);
  const contentType = response.headers.get("content-type")?.toLowerCase() ?? "";
  if (!contentType.includes("text/html")) return iconUpload(await readBytes(response, MAX_ICON_BYTES));
  const html = new TextDecoder().decode(await readBytes(response, MAX_HTML_BYTES));
  let lastError: unknown = new Error("Website does not expose a supported icon");
  for (const candidate of iconCandidates(html, url)) {
    try {
      return iconUpload(await readBytes(await fetchOk(fetchIcon, candidate), MAX_ICON_BYTES));
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError;
}