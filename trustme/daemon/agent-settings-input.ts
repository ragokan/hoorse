// Validation of what the agent create/update RPCs accept (agent-settings.ts). Every function throws an AgentError with
// text the app shows as it is.
import { parseModelRef } from "../opencode-plugin/src/agents/register";
import { AgentError } from "./agents";
import { record } from "./agent-settings-files";
import type { Google, Reach } from "./agent-tools";
import { hasLucideIcon } from "./icons";

export const NAME_MAX = 60;
export const INSTRUCTIONS_MAX_BYTES = 64 * 1024;
/** The picture's data URI (as Hoorse's project picker writes it: a raster, or its square SVG wrapper). */
export const IMAGE_MAX_BYTES = 128 * 1024;
export const DEFAULT_MODEL = "claude-agent/claude-sonnet-5-5#high";

export function parseName(value: unknown): string {
  if (typeof value !== "string") throw new AgentError("name is required");
  const name = value.trim();
  // eslint-disable-next-line no-control-regex
  if (!name || name.length > NAME_MAX || /[\u0000-\u001f\u007f]/.test(name))
    throw new AgentError(`name must be 1 to ${NAME_MAX} characters`);
  return name;
}

export function parseModel(value: unknown): string {
  if (typeof value !== "string") throw new AgentError("model: model must be a non-empty string");
  const parsed = parseModelRef(value);
  if (typeof parsed === "string") throw new AgentError(`model: ${parsed}`);
  return value;
}

export function parseInstructions(value: unknown): string {
  if (typeof value !== "string") throw new AgentError("instructions must be text");
  if (Buffer.byteLength(value) > INSTRUCTIONS_MAX_BYTES)
    throw new AgentError("instructions are limited to 64 KB");
  return value;
}

export interface Appearance {
  glyph: string;
  color: string;
}

export function parseAppearance(glyph: unknown, color: unknown): Appearance {
  if (typeof glyph !== "string" || !hasLucideIcon(glyph)) throw new AgentError("Unknown icon");
  if (typeof color !== "string" || !/^#[0-9a-fA-F]{6}$/.test(color))
    throw new AgentError("The colour must look like #rrggbb");
  return { glyph, color: color.toLowerCase() };
}

const RASTER = /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/]+={0,2})$/;
const WRAPPER =
  /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" viewBox="0 0 \d+ \d+" width="\d+" height="\d+"><image x="0" y="0" width="\d+" height="\d+" preserveAspectRatio="xMidYMid slice" href="data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}"\/><\/svg>$/;

/**
 * An uploaded picture: a PNG/JPEG/WebP data URI (checked by its signature), or the square SVG wrapper around one
 * that the app's picker builds (checked against exactly that shape, so no script or link can ride in it).
 */
export function parseImage(value: unknown): string {
  if (typeof value !== "string" || value.length > IMAGE_MAX_BYTES)
    throw new AgentError("The picture is limited to 96 KB");
  const raster = RASTER.exec(value);
  if (raster) {
    const bytes = Buffer.from(raster[2], "base64");
    const png = bytes
      .subarray(0, 8)
      .equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    const jpeg = bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
    const webp =
      bytes.subarray(0, 4).toString("latin1") === "RIFF" &&
      bytes.subarray(8, 12).toString("latin1") === "WEBP";
    const kind = raster[1];
    if ((kind === "png" && png) || (kind === "jpeg" && jpeg) || (kind === "webp" && webp))
      return value;
    throw new AgentError("The picture could not be read");
  }
  if (value.startsWith("data:image/svg+xml,")) {
    try {
      if (WRAPPER.test(decodeURIComponent(value.slice("data:image/svg+xml,".length)))) return value;
    } catch {
      // A malformed escape is refused below like any other picture.
    }
  }
  throw new AgentError("The picture must be a PNG, JPEG or WebP image");
}

export interface ReachInput {
  browser?: unknown;
  web?: unknown;
  images?: unknown;
  google?: unknown;
  messageAgents?: unknown;
}

/** The reach after applying the partial input on top of the current one. */
export function parseReach(
  input: ReachInput,
  current: Reach,
  knownPeople: ReadonlySet<string>,
  messageable: (directory: string) => boolean,
): Reach {
  let browser = current.browser;
  if (input.browser !== undefined) {
    if (typeof input.browser !== "boolean") throw new AgentError("browser must be true or false");
    browser = input.browser;
  }
  let web = current.web;
  if (input.web !== undefined) {
    if (typeof input.web !== "boolean") throw new AgentError("web must be true or false");
    web = input.web;
  }
  let images = current.images;
  if (input.images !== undefined) {
    if (typeof input.images !== "boolean") throw new AgentError("images must be true or false");
    images = input.images;
  }
  let google: Google = current.google;
  if (input.google !== undefined) {
    const value = record(input.google);
    if (!value) throw new AgentError("google must be an object");
    const flag = (key: "gmail" | "calendar") => {
      const next = value[key];
      if (next === undefined) return google[key];
      if (typeof next !== "boolean") throw new AgentError(`google.${key} must be true or false`);
      return next;
    };
    let person = google.person;
    if (value.person !== undefined) {
      if (
        value.person !== null &&
        (typeof value.person !== "string" || !knownPeople.has(value.person))
      )
        throw new AgentError("google.person names someone who isn't in the household");
      person = value.person === null ? undefined : value.person;
    }
    google = { gmail: flag("gmail"), calendar: flag("calendar"), ...(person ? { person } : {}) };
  }
  let messageAgents = current.messageAgents;
  if (input.messageAgents !== undefined) {
    const list = input.messageAgents;
    if (!Array.isArray(list) || !list.every((item): item is string => typeof item === "string"))
      throw new AgentError("messageAgents must be a list of agents");
    const unique = [...new Set(list)];
    if (unique.some((directory) => !messageable(directory)))
      throw new AgentError("messageAgents names an agent you can't reach");
    messageAgents = unique;
  }
  return { browser, google, messageAgents, web, images };
}
