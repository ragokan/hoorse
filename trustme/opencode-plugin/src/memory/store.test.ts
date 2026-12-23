import { afterAll, beforeAll, expect, test } from "bun:test";
import { chmod, mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  addEntry,
  agentPlace,
  changeEntry,
  checkFileName,
  foldText,
  listEntries,
  memoryFiles,
  personPlace,
  searchEntries,
  withIds,
} from "./store";

let root = "";
const day = new Date(2026, 11, 16, 12);

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "trustme-memory-store-"));
});

afterAll(() => rm(root, { recursive: true, force: true }));

const LEGACY = [
  "# Trips",
  "",
  "- 2026-11-24 · manual: Alex prefers window seats",
  "- 2026-11-24 · automatic: The family car is a blue estate",
  "- 2026-12-10 (automatic): Sam's passport expires in March",
  "- 2026-12-10 (manual): Robin is allergic to peanuts",
  "- An undated note from the old importer",
  "Some text that isn't an entry.",
  "",
].join("\n");

async function agentWith(name: string, files: Record<string, string>) {
  const dir = join(root, "agents", name);
  await mkdir(join(dir, "memory"), { recursive: true });
  for (const [file, content] of Object.entries(files))
    await writeFile(join(dir, "memory", file), content);
  return agentPlace(dir);
}

test("every legacy entry shape is read, with its date and source", async () => {
  const place = await agentWith("trips", { "MEMORY.md": LEGACY });
  const entries = await listEntries(place);
  expect(entries.map(({ date, source, text }) => ({ date, source, text }))).toEqual([
    { date: "2026-11-24", source: "manual", text: "Alex prefers window seats" },
    { date: "2026-11-24", source: "automatic", text: "The family car is a blue estate" },
    { date: "2026-12-10", source: "automatic", text: "Sam's passport expires in March" },
    { date: "2026-12-10", source: "manual", text: "Robin is allergic to peanuts" },
    { date: undefined, source: undefined, text: "An undated note from the old importer" },
  ]);
  expect(new Set(entries.map((entry) => entry.id)).size).toBe(5);
  expect(entries.every((entry) => entry.scope === "agent" && entry.file === "MEMORY.md")).toBe(
    true,
  );
});

test("updating or removing one entry leaves every other byte of the file as it was", async () => {
  const place = await agentWith("edit", { "MEMORY.md": LEGACY });
  const path = join(place.dir, "MEMORY.md");
  const [, car, passport] = await listEntries(place);
  if (!car || !passport) throw new Error("entries missing");
  const updated = await changeEntry(
    place,
    car.id,
    "  The family car is a  green estate\n",
    "manual",
    day,
  );
  expect(updated?.text).toBe("The family car is a green estate");
  expect(await readFile(path, "utf8")).toBe(
    LEGACY.replace(
      "- 2026-11-24 · automatic: The family car is a blue estate",
      "- 2026-12-16 · manual: The family car is a green estate",
    ),
  );
  await changeEntry(place, passport.id, undefined, "manual", day);
  expect(await readFile(path, "utf8")).toBe(
    LEGACY.replace(
      "- 2026-11-24 · automatic: The family car is a blue estate",
      "- 2026-12-16 · manual: The family car is a green estate",
    ).replace("- 2026-12-10 (automatic): Sam's passport expires in March\n", ""),
  );
  // The old id is gone: the caller is told to search again.
  await expect(changeEntry(place, car.id, "again", "manual", day)).rejects.toThrow("search again");
});

test("identical lines get their own ids, and an edit reaches the one asked for", async () => {
  const line = "- 2026-11-24 · manual: Water the plants";
  const place = await agentWith("twins", { "MEMORY.md": `${line}\n${line}\n` });
  const [first, second] = await listEntries(place);
  if (!first || !second) throw new Error("entries missing");
  expect(first.id).not.toBe(second.id);
  await changeEntry(place, second.id, "Water the plants on Sundays", "manual", day);
  expect(await readFile(join(place.dir, "MEMORY.md"), "utf8")).toBe(
    `${line}\n- 2026-12-16 · manual: Water the plants on Sundays\n`,
  );
});

test("adding creates the folder and file privately, and appends after a missing final newline", async () => {
  const place = agentPlace(join(root, "agents", "fresh"));
  const entry = await addEntry(place, "Sam likes tea", "manual", day);
  expect(entry).toMatchObject({
    scope: "agent",
    file: "MEMORY.md",
    date: "2026-12-16",
    source: "manual",
  });
  expect((await stat(place.dir)).mode & 0o777).toBe(0o700);
  expect((await stat(join(place.dir, "MEMORY.md"))).mode & 0o777).toBe(0o600);
  await writeFile(join(place.dir, "MEMORY.md"), "# Notes\n- 2026-12-01 · manual: First");
  await chmod(join(place.dir, "MEMORY.md"), 0o640);
  const second = await addEntry(place, "Second", "automatic", day);
  expect(await readFile(join(place.dir, "MEMORY.md"), "utf8")).toBe(
    "# Notes\n- 2026-12-01 · manual: First\n- 2026-12-16 · automatic: Second\n",
  );
  // An existing file keeps its mode.
  expect((await stat(join(place.dir, "MEMORY.md"))).mode & 0o777).toBe(0o640);
  expect((await listEntries(place)).at(-1)?.id).toBe(second.id);
});

test("concurrent adds all land", async () => {
  const place = agentPlace(join(root, "agents", "busy"));
  await Promise.all(
    Array.from({ length: 25 }, (_, n) => addEntry(place, `Fact ${n}`, "automatic", day)),
  );
  const texts = (await listEntries(place)).map((entry) => entry.text).sort();
  expect(texts).toEqual(Array.from({ length: 25 }, (_, n) => `Fact ${n}`).sort());
});

test("text is one line, not empty and not too long", async () => {
  const place = agentPlace(join(root, "agents", "limits"));
  await expect(addEntry(place, "   ", "manual", day)).rejects.toThrow("text");
  await expect(addEntry(place, "x".repeat(1001), "manual", day)).rejects.toThrow("1000");
  const entry = await addEntry(place, "one\nfact\twith  spaces", "manual", day);
  expect(entry.text).toBe("one fact with spaces");
});

test("search folds case, accents and Turkish i, needs every word, and puts the newest first", async () => {
  const place = await agentWith("search", {
    "MEMORY.md": [
      "- 2026-11-01 · manual: İstanbul trip in May",
      "- 2026-12-01 · manual: Şeker-free cake for the istanbul visit",
      "- 2026-11-15 · manual: Ankara trip in June",
      "",
    ].join("\n"),
    "trips.md": "- 2026-12-05 · automatic: Book the ISTANBUL hotel\n",
  });
  const found = await searchEntries([place], "istanbul");
  expect(found.map((entry) => [entry.date, entry.file])).toEqual([
    ["2026-12-05", "trips.md"],
    ["2026-12-01", "MEMORY.md"],
    ["2026-11-01", "MEMORY.md"],
  ]);
  expect((await searchEntries([place], "seker ISTANBUL")).map((entry) => entry.date)).toEqual([
    "2026-12-01",
  ]);
  expect(await searchEntries([place], "istanbul june")).toEqual([]);
  expect((await searchEntries([place], "trip", 1)).length).toBe(1);
  await expect(searchEntries([place], "   ")).rejects.toThrow("words");
  expect(foldText("İĞDIR ılık")).toBe("igdir ilik");
});

test("an agent reads every top-level .md in memory/, MEMORY.md first; a person reads one file", async () => {
  const place = await agentWith("files", {
    "MEMORY.md": "- a\n",
    "zeta.md": "- z\n",
    "alpha.md": "- b\n",
    "notes.txt": "- not memory\n",
    ".hidden.md": "- hidden\n",
  });
  expect(await memoryFiles(place)).toEqual(["MEMORY.md", "alpha.md", "zeta.md"]);
  expect(await memoryFiles(personPlace(root, "alex"))).toEqual(["alex.md"]);
  expect(() => personPlace(root, "../alex")).toThrow();
});

test("topic file names stay inside memory/", () => {
  expect(checkFileName(" trips.md ")).toBe("trips.md");
  for (const bad of ["../MEMORY.md", "a/b.md", "a\\b.md", ".hidden.md", "notes.txt", ""])
    expect(() => checkFileName(bad)).toThrow("inside memory/");
});

test("withIds marks entry lines with the ids edits use", async () => {
  const place = await agentWith("ids", { "MEMORY.md": LEGACY });
  const ids = (await listEntries(place)).map((entry) => entry.id);
  const shown = withIds(place, "MEMORY.md", LEGACY).split("\n");
  expect(shown[0]).toBe("# Trips");
  expect(shown[2]).toBe(`[${ids[0]}] - 2026-11-24 · manual: Alex prefers window seats`);
  expect(shown[7]).toBe("Some text that isn't an entry.");
});
