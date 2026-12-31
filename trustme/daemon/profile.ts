// Settings → Profile (`trustme.people.update`): a person changes their own name and picture. people.json is edited by hand
// too, so a write keeps every other key and every other person as they are, and the result must still parse. A picture
// is a PNG, JPEG or WebP data URI of at most 96 KB (the app resizes it first), written to a new file
// <root>/daemon/avatars/<id>-<time>.<ext>: nothing an earlier picture lives in is overwritten or removed.
import { join } from "node:path";
import { writeAtomic } from "../opencode-plugin/src/disk";
import { readJson, record, writeJson } from "./agent-settings-files";
import { AgentError, AVATAR_MAX_BYTES } from "./agents";
import { parsePeople, type People, type Person } from "./people";

const NAME_MAX = 60;
const PICTURE = /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/]+={0,2})$/;
const EXTENSIONS: Record<string, string> = {
  "image/png": ".png",
  "image/jpeg": ".jpg",
  "image/webp": ".webp",
};

export interface ProfileUpdate {
  name?: string;
  /** A data URI, or null to remove the picture. */
  avatar?: string | null;
}

export function parseProfileName(value: unknown): string {
  if (typeof value !== "string") throw new AgentError("The name must be text");
  const name = value.replace(/\s+/g, " ").trim();
  if (!name) throw new AgentError("Write a name");
  if (name.length > NAME_MAX)
    throw new AgentError(`Keep the name under ${NAME_MAX + 1} characters`);
  // Controls are single UTF-16 units, so scanning units finds them all.
  const control = name
    .split("")
    .some((unit) => unit.charCodeAt(0) < 0x20 || unit.charCodeAt(0) === 0x7f);
  if (control) throw new AgentError("The name has characters that can't be shown");
  return name;
}

function signatureMatches(type: string, bytes: Uint8Array): boolean {
  const starts = (...head: number[]) => head.every((byte, index) => bytes[index] === byte);
  if (type === "image/png") return starts(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a);
  if (type === "image/jpeg") return starts(0xff, 0xd8, 0xff);
  const ascii = (from: number, to: number) => String.fromCharCode(...bytes.subarray(from, to));
  return ascii(0, 4) === "RIFF" && ascii(8, 12) === "WEBP";
}

export function parseProfilePicture(value: unknown): { extension: string; bytes: Uint8Array } {
  if (typeof value !== "string" || value.length > AVATAR_MAX_BYTES * 2)
    throw new AgentError("Choose a picture up to 96 KB");
  const match = PICTURE.exec(value);
  if (!match) throw new AgentError("Use a PNG, JPEG or WebP picture");
  const type = match[1];
  const bytes = new Uint8Array(Buffer.from(match[2], "base64"));
  if (bytes.length === 0) throw new AgentError("That picture is empty");
  if (bytes.length > AVATAR_MAX_BYTES) throw new AgentError("Choose a picture up to 96 KB");
  if (!signatureMatches(type, bytes)) throw new AgentError("Use a PNG, JPEG or WebP picture");
  return { extension: EXTENSIONS[type], bytes };
}

/** Applies the caller's own change to people.json (and writes a new picture); returns the person as now saved. */
export function updateProfile(
  people: People,
  root: string,
  person: Person,
  input: unknown,
  now: () => number = Date.now,
): Person {
  const value = record(input) ?? {};
  const name = value.name === undefined ? undefined : parseProfileName(value.name);
  const picture =
    value.avatar === undefined || value.avatar === null
      ? value.avatar
      : parseProfilePicture(value.avatar);
  if (name === undefined && picture === undefined) throw new AgentError("Nothing to change");
  const raw = readJson(people.file);
  const list = Array.isArray(raw.people) ? raw.people : [];
  const index = list.findIndex((row) => record(row)?.id === person.id);
  if (index < 0) throw new AgentError("You are not in this household's list");
  const row: Record<string, unknown> = { ...record(list[index]) };
  if (name !== undefined) row.name = name;
  if (picture === null) delete row.avatar;
  if (picture) {
    const file = `avatars/${person.id}-${now().toString(36)}${picture.extension}`;
    writeAtomic(join(root, "daemon", file), picture.bytes);
    row.avatar = file;
  }
  const next = { ...raw, people: list.map((entry, at) => (at === index ? row : entry)) };
  // A change that would make people.json unreadable (for every connection) is refused before it is written.
  parsePeople(next);
  writeJson(people.file, next);
  const saved = people.byId(person.id);
  if (!saved) throw new AgentError("You are not in this household's list");
  return saved;
}
