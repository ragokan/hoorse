// Agent and person memory files (docs/trustme.md#memory). An agent's memories are the Markdown files in its folder's
// memory/ (its AGENTS.md names MEMORY.md with an @ line, which nothing expands; settings/turn-context.ts adds the entries
// to each turn); a person's are one private file under the instance root. An entry is a top-level bullet: new ones
// are `- <day> · <source>: <text>`, and the older `- <day> (<source>): <text>` and undated `- <text>` are read too. Every
// other line (headings, notes) is kept as it is. No tool or model call lives here, so an MCP server could serve the
// same files later.
import { createHash, randomUUID } from "node:crypto";
import { chmod, mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";

export type MemoryScope = "agent" | "person";
export type MemorySource = "manual" | "automatic";

/** Where one scope's memories are: the folder, the file new entries go to, and the files it reads. */
export interface MemoryPlace {
  readonly scope: MemoryScope;
  readonly dir: string;
  /** The file new entries are added to (a name inside `dir`). */
  readonly main: string;
  /** Only `main` is read (a person's one file); otherwise every top-level .md file in `dir`. */
  readonly single: boolean;
}

export interface MemoryEntry {
  readonly id: string;
  readonly scope: MemoryScope;
  readonly file: string;
  readonly date?: string;
  readonly source?: string;
  readonly text: string;
}

export const MAX_MEMORY_TEXT = 1_000;
const PERSON_ID = /^[a-z0-9-]{1,32}$/;
const FILE_NAME = /^[^/\\]+\.md$/;
// "- 2026-11-24 · manual: text", the older "- 2026-11-24 (automatic): text", and an undated "- text".
const DATED_DOT = /^[-*]\s+(\d{4}-\d{2}-\d{2})\s+·\s+([a-z]+):\s?(.*)$/;
const DATED_PAREN = /^[-*]\s+(\d{4}-\d{2}-\d{2})\s+\(([a-z]+)\):\s?(.*)$/;
const BULLET = /^[-*]\s+(.*)$/;

export function agentPlace(agentDir: string): MemoryPlace {
  return { scope: "agent", dir: join(agentDir, "memory"), main: "MEMORY.md", single: false };
}

export function personPlace(root: string, person: string): MemoryPlace {
  if (!PERSON_ID.test(person)) throw new Error("Not a person id.");
  return {
    scope: "person",
    dir: join(root, "memory", "people"),
    main: person + ".md",
    single: true,
  };
}

/** One entry's date, source and text, or undefined for a line that isn't an entry. */
export function parseEntryLine(
  line: string,
): { date?: string; source?: string; text: string } | undefined {
  const dated = DATED_DOT.exec(line) ?? DATED_PAREN.exec(line);
  if (dated) return { date: dated[1], source: dated[2], text: (dated[3] ?? "").trim() };
  const bullet = BULLET.exec(line);
  return bullet ? { text: (bullet[1] ?? "").trim() } : undefined;
}

/** A new entry's line: `- <day> · <source>: <text>`, the text on one line. */
export function formatEntry(text: string, source: MemorySource, now: Date): string {
  return "- " + localDay(now) + " · " + source + ": " + cleanText(text);
}

export function cleanText(text: string): string {
  const clean = text.replace(/\s+/g, " ").trim();
  if (!clean) throw new Error("Give the memory's text.");
  if (clean.length > MAX_MEMORY_TEXT)
    throw new Error("A memory is at most " + MAX_MEMORY_TEXT + " characters; keep it to one fact.");
  return clean;
}

function localDay(now: Date): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

/** For matching: lower case, no diacritics, Turkish dotless and dotted i as i. */
export function foldText(value: string): string {
  return value
    .replace(/[ıİ]/g, "i")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
}

/** A topic file's name inside memory/: no folders, no "..", Markdown only. */
export function checkFileName(name: string): string {
  const trimmed = name.trim();
  if (!FILE_NAME.test(trimmed) || trimmed.startsWith("."))
    throw new Error("Give a file name inside memory/, such as MEMORY.md.");
  return trimmed;
}

const isMissing = (error: unknown) =>
  error instanceof Error && "code" in error && error.code === "ENOENT";

async function readText(path: string): Promise<string | undefined> {
  try {
    return await readFile(path, "utf8");
  } catch (error) {
    if (isMissing(error)) return undefined;
    throw error;
  }
}

/** The entries of one file's text, each with an id that stays the same while its line does. */
export function entriesOf(place: MemoryPlace, file: string, content: string): MemoryEntry[] {
  const seen = new Map<string, number>();
  const entries: MemoryEntry[] = [];
  for (const line of content.split("\n")) {
    const parsed = parseEntryLine(line);
    if (!parsed) continue;
    const nth = seen.get(line) ?? 0;
    seen.set(line, nth + 1);
    entries.push({
      id: entryId(place.scope, file, line, nth),
      scope: place.scope,
      file,
      ...parsed,
    });
  }
  return entries;
}

/** The file's text with "[id] " before each entry line, for a reader that will update or remove entries. */
export function withIds(place: MemoryPlace, file: string, content: string): string {
  const seen = new Map<string, number>();
  return content
    .split("\n")
    .map((line) => {
      if (!parseEntryLine(line)) return line;
      const nth = seen.get(line) ?? 0;
      seen.set(line, nth + 1);
      return `[${entryId(place.scope, file, line, nth)}] ${line}`;
    })
    .join("\n");
}

function entryId(scope: MemoryScope, file: string, line: string, nth: number): string {
  return createHash("sha256")
    .update([scope, file, line, String(nth)].join("\0"))
    .digest("hex")
    .slice(0, 10);
}

/** The .md files a place reads, its main file first. */
export async function memoryFiles(place: MemoryPlace): Promise<string[]> {
  if (place.single) return [place.main];
  let names: string[];
  try {
    names = await readdir(place.dir);
  } catch (error) {
    if (isMissing(error)) return [place.main];
    throw error;
  }
  const topics = names.filter(
    (name) => name !== place.main && FILE_NAME.test(name) && !name.startsWith("."),
  );
  return [place.main, ...topics.sort()];
}

export async function readMemoryFile(
  place: MemoryPlace,
  file: string,
): Promise<string | undefined> {
  return readText(join(place.dir, file));
}

export async function listEntries(place: MemoryPlace): Promise<MemoryEntry[]> {
  const all: MemoryEntry[] = [];
  for (const file of await memoryFiles(place)) {
    const content = await readMemoryFile(place, file);
    if (content !== undefined) all.push(...entriesOf(place, file, content));
  }
  return all;
}

/** Entries whose date, source or text contains every word of `query`, newest first, at most `limit`. */
export async function searchEntries(
  places: readonly MemoryPlace[],
  query: string,
  limit = 20,
): Promise<MemoryEntry[]> {
  const words = foldText(query).split(/\s+/).filter(Boolean);
  if (words.length === 0) throw new Error("Give words to search for.");
  const found: MemoryEntry[] = [];
  for (const place of places)
    for (const entry of await listEntries(place)) {
      const haystack = foldText([entry.date ?? "", entry.source ?? "", entry.text].join(" "));
      if (words.every((word) => haystack.includes(word))) found.push(entry);
    }
  // Undated entries sort last; the sort is stable, so equal days keep file order.
  return found.sort((a, b) => (b.date ?? "").localeCompare(a.date ?? "")).slice(0, limit);
}

const queues = new Map<string, Promise<void>>();

/** Runs `task` after every earlier task on the same file in this process has settled. */
async function serialized<T>(path: string, task: () => Promise<T>): Promise<T> {
  const previous = queues.get(path) ?? Promise.resolve();
  const run = previous.then(task);
  const settled = run.then(
    () => undefined,
    () => undefined,
  );
  queues.set(path, settled);
  try {
    return await run;
  } finally {
    if (queues.get(path) === settled) queues.delete(path);
  }
}

async function modeOf(path: string): Promise<number | undefined> {
  try {
    return (await stat(path)).mode & 0o777;
  } catch (error) {
    if (isMissing(error)) return undefined;
    throw error;
  }
}

/** Replaces a file in one step (a temporary file beside it, then a rename), keeping its mode; new files are 0600. */
async function writeAtomic(path: string, content: string): Promise<void> {
  const mode = (await modeOf(path)) ?? 0o600;
  const temp = `${path}.${randomUUID()}.tmp`;
  try {
    await writeFile(temp, content, { mode });
    await chmod(temp, mode);
    await rename(temp, path);
  } catch (error) {
    await rm(temp, { force: true });
    throw error;
  }
}

/** Replaces a whole file in one step, queued behind other writes to it in this process; new files are 0600. */
export function replaceFile(path: string, content: string): Promise<void> {
  return serialized(path, () => writeAtomic(path, content));
}

/** Adds an entry to the place's main file, creating its folder (0700) and file (0600) when missing. */
export async function addEntry(
  place: MemoryPlace,
  text: string,
  source: MemorySource,
  now = new Date(),
): Promise<MemoryEntry> {
  const line = formatEntry(text, source, now);
  const path = join(place.dir, place.main);
  return serialized(path, async () => {
    await mkdir(place.dir, { recursive: true, mode: 0o700 });
    const content = (await readText(path)) ?? "";
    const separator = content === "" || content.endsWith("\n") ? "" : "\n";
    const lines = (content + separator + line).split("\n");
    await writeAtomic(path, lines.join("\n") + "\n");
    return entryAt(place, place.main, lines, lines.length - 1);
  });
}

/** Replaces (`text`) or removes (undefined) the entry with `id`; the rest of its file stays byte for byte. */
export async function changeEntry(
  place: MemoryPlace,
  id: string,
  text: string | undefined,
  source: MemorySource,
  now = new Date(),
): Promise<MemoryEntry | undefined> {
  const file = (await listEntries(place)).find((entry) => entry.id === id)?.file;
  if (file === undefined) throw staleId();
  const path = join(place.dir, file);
  return serialized(path, async () => {
    const content = (await readText(path)) ?? "";
    const lines = content.split("\n");
    const index = indexOfEntry(place, file, lines, id);
    if (index === undefined) throw staleId();
    if (text === undefined) lines.splice(index, 1);
    else lines[index] = formatEntry(text, source, now);
    const next = lines.join("\n");
    await writeAtomic(path, next);
    return text === undefined ? undefined : entryAt(place, file, lines, index);
  });
}

function indexOfEntry(place: MemoryPlace, file: string, lines: readonly string[], id: string) {
  const seen = new Map<string, number>();
  for (const [index, line] of lines.entries()) {
    if (!parseEntryLine(line)) continue;
    const nth = seen.get(line) ?? 0;
    seen.set(line, nth + 1);
    if (entryId(place.scope, file, line, nth) === id) return index;
  }
  return undefined;
}

/** The entry on line `index`, with the id it has in the whole file. */
function entryAt(
  place: MemoryPlace,
  file: string,
  lines: readonly string[],
  index: number,
): MemoryEntry {
  const line = lines[index] ?? "";
  const parsed = parseEntryLine(line);
  if (!parsed) throw new Error("The memory couldn't be read back.");
  const nth = lines.slice(0, index).filter((other) => other === line).length;
  return { id: entryId(place.scope, file, line, nth), scope: place.scope, file, ...parsed };
}

const staleId = () => new Error("No memory has that id any more; search again for its current id.");
