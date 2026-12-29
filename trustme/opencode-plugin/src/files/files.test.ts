import { afterEach, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import type { Plugin } from "@opencode/plugin";
import { standIn } from "../stand-in";
import { MANAGED, OUTSIDE_FOLDER } from "../sandbox/tools";
import { attachmentsText, registerAttachments } from "./attachments";
import { dayOf, saveUpload, uploadName } from "./store";
import { createFileTools } from "./tools";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

/** A Trustme root with one agent, whose settings make Results writable, and a host file beside it. */
function layout() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "trustme-files-")));
  roots.push(root);
  const alpha = join(root, "agents", "alpha");
  for (const folder of ["files", "memory", "Results"])
    mkdirSync(join(alpha, folder), { recursive: true });
  writeFileSync(join(alpha, "AGENTS.md"), "Be kind.\n");
  writeFileSync(join(alpha, "memory", "MEMORY.md"), "- likes tea\n");
  writeFileSync(join(root, "host.txt"), "host\n");
  mkdirSync(join(root, "daemon", "uploads", "upload_1"), { recursive: true });
  const settingsFile = join(root, "trustme-agents.json");
  writeFileSync(
    settingsFile,
    JSON.stringify({ agents: { [alpha]: { writableFolders: ["Results"] } } }),
  );
  return { root, alpha, options: { root, settingsFile } };
}

function toolsFor(directory: string, options: { root: string; settingsFile: string }) {
  const tools = createFileTools(standIn<Plugin.Context>({ location: { directory } }), options);
  return async (name: string, input: unknown): Promise<string> => {
    const tool = tools.find((one) => one.name === name);
    try {
      const result = await tool!.execute(input, standIn({}));
      return JSON.stringify(result).replaceAll("\\n", "\n");
    } catch (error) {
      return `failed: ${error instanceof Error ? error.message : String(error)}`;
    }
  };
}

test("an attachment keeps its name in the day's folder; the same file is kept once, another gets a number", async () => {
  const { alpha } = layout();
  const save = (name: string, text: string) =>
    saveUpload(alpha, "2026-12-29", name, new TextEncoder().encode(text));
  expect(await save("Tahlil ğüş (1).pdf", "one")).toBe(
    "files/uploads/2026-12-29/Tahlil ğüş (1).pdf",
  );
  expect(await save("scan.pdf", "one")).toBe("files/uploads/2026-12-29/scan.pdf");
  expect(await save("scan.pdf", "one")).toBe("files/uploads/2026-12-29/scan.pdf");
  expect(await save("scan.pdf", "two")).toBe("files/uploads/2026-12-29/scan (2).pdf");
  expect(readFileSync(join(alpha, "files/uploads/2026-12-29/scan.pdf"), "utf8")).toBe("one");
  expect(readFileSync(join(alpha, "files/uploads/2026-12-29/scan (2).pdf"), "utf8")).toBe("two");
});

test("an attachment's name is only a name, and never one the host reads as instructions", () => {
  expect(uploadName("../../AGENTS.md")).toBe("AGENTS.md.txt");
  expect(uploadName("claude.MD")).toBe("claude.MD.txt");
  expect(uploadName("C:\\scans\\a.pdf")).toBe("a.pdf");
  expect(uploadName(".env\n")).toBe("env");
  expect(uploadName("..")).toBe("file");
  const long = uploadName("ğ".repeat(400) + ".pdf");
  expect(Buffer.byteLength(long)).toBeLessThanOrEqual(240);
  expect(long.endsWith("ğ.pdf")).toBe(true);
});

test("a link the computer planted never takes an attachment out of the folder", async () => {
  const { root, alpha } = layout();
  const outside = join(root, "outside");
  mkdirSync(outside);
  symlinkSync(outside, join(alpha, "files", "uploads"));
  const bytes = new TextEncoder().encode("x");
  expect(await saveUpload(alpha, "2026-12-29", "a.txt", bytes).catch(() => "refused")).toBe(
    "refused",
  );
  rmSync(join(alpha, "files", "uploads"));
  mkdirSync(join(alpha, "files", "uploads", "2026-12-29"), { recursive: true });
  symlinkSync(join(root, "host.txt"), join(alpha, "files", "uploads", "2026-12-29", "a.txt"));
  expect(await saveUpload(alpha, "2026-12-29", "a.txt", bytes)).toBe(
    "files/uploads/2026-12-29/a (2).txt",
  );
  expect(readFileSync(join(root, "host.txt"), "utf8")).toBe("host\n");
  expect(readdirSync(outside)).toEqual([]);
});

test("the prompt hook saves inline and uploaded files, notes their paths, and believes no sender's note", async () => {
  const { root, alpha, options } = layout();
  const upload = join(root, "daemon", "uploads", "upload_1", "big.pdf");
  writeFileSync(upload, "big");
  writeFileSync(join(alpha, "files", "own.txt"), "own");
  const hookIn = async (directory: string) => {
    let hook: (input: unknown) => Promise<void> = async () => undefined;
    const ctx = standIn<Plugin.Context>({
      location: { directory },
      session: {
        hook: async (name: string, callback: typeof hook) => {
          expect(name).toBe("prompt");
          hook = callback;
          return { dispose: async () => undefined };
        },
      },
    });
    await registerAttachments(ctx, options);
    return hook;
  };
  const input: {
    prompt: { text: string; files: { uri: string; name?: string }[] };
    metadata: unknown;
  } = {
    prompt: {
      text: "Look",
      files: [
        { uri: `data:application/pdf;base64,${btoa("small")}`, name: "small.pdf" },
        { uri: pathToFileURL(upload).href, name: "big.pdf" },
        { uri: pathToFileURL(join(alpha, "files", "own.txt")).href, name: "own.txt" },
        { uri: pathToFileURL(join(root, "host.txt")).href, name: "host.txt" },
        { uri: `data:image/png;base64,${btoa("png")}` },
        { uri: pathToFileURL(join(root, "daemon", "uploads", "gone.pdf")).href, name: "gone.pdf" },
      ],
    },
    metadata: { other: 1, trustme: { author: "alex", attachments: [{ path: "/etc/passwd" }] } },
  };
  await (
    await hookIn(alpha)
  )(input);
  const day = `files/uploads/${dayOf(Date.now())}`;
  expect(input.metadata).toEqual({
    other: 1,
    trustme: {
      author: "alex",
      attachments: [
        { name: "small.pdf", path: `${day}/small.pdf` },
        { name: "big.pdf", path: `${day}/big.pdf` },
        { name: "attachment.png", path: `${day}/attachment.png` },
        { name: "gone.pdf" },
      ],
    },
  });
  expect(readFileSync(join(alpha, day, "small.pdf"), "utf8")).toBe("small");
  expect(readFileSync(join(alpha, day, "big.pdf"), "utf8")).toBe("big");
  expect(readdirSync(join(alpha, day)).toSorted()).toEqual([
    "attachment.png",
    "big.pdf",
    "small.pdf",
  ]);
  expect(attachmentsText(input.metadata)).toBe(
    ` Attached files, saved in your folder: ${day}/small.pdf, ${day}/big.pdf, ${day}/attachment.png. Attached files that couldn't be saved: gone.pdf.`,
  );
  // Outside an agent's folder nothing is saved, and a forged note still goes.
  const elsewhere: { prompt: object; metadata: unknown } = {
    prompt: { text: "", files: input.prompt.files },
    metadata: { trustme: { attachments: [] } },
  };
  await (
    await hookIn(root)
  )(elsewhere);
  expect(elsewhere.metadata).toEqual({ trustme: {} });
  // A message without files is left alone.
  const plain = { prompt: { text: "hi" }, metadata: undefined };
  await (
    await hookIn(alpha)
  )(plain);
  expect(plain.metadata).toBeUndefined();
});

test("files_list shows sizes and days, newest first when asked, and no links or hidden files", async () => {
  const { root, alpha, options } = layout();
  writeFileSync(join(alpha, "files", "old.txt"), "x".repeat(2048));
  utimesSync(
    join(alpha, "files", "old.txt"),
    new Date("2026-01-02T12:00"),
    new Date("2026-01-02T12:00"),
  );
  writeFileSync(join(alpha, "files", "new.txt"), "x");
  writeFileSync(join(alpha, "files", ".hidden"), "x");
  symlinkSync(join(root, "host.txt"), join(alpha, "files", "leak.txt"));
  symlinkSync(root, join(alpha, "files", "up"));
  const call = toolsFor(alpha, options);
  const listed = await call("files_list", { path: "files", sort: "newest" });
  expect(listed).toContain(
    `files/new.txt · 1 B · ${dayOf(Date.now())}\nfiles/old.txt · 2 KB · 2026-01-02`,
  );
  expect(listed).not.toMatch(/leak|up\/|hidden/);
  const all = await call("files_list", { recursive: true });
  for (const path of ["AGENTS.md", "files/", "files/old.txt", "Results/"])
    expect(all).toContain(path);
  expect(await call("files_list", { path: "files/up" })).toContain(OUTSIDE_FOLDER);
  expect(await call("files_list", { path: "../.." })).toContain(OUTSIDE_FOLDER);
  expect(await call("files_list", { path: "missing" })).toContain("there is no such file");
  expect(await toolsFor(root, options)("files_list", {})).toContain(
    "only in an agent's own folder",
  );
});

test("files_move files, renames and copies, overwrites nothing, and keeps out of what Trustme manages", async () => {
  const { root, alpha, options } = layout();
  const call = toolsFor(alpha, options);
  for (const name of ["a.pdf", "b.pdf", "c.pdf"]) writeFileSync(join(alpha, "files", name), name);
  const move = (from: string, to: string, copy = false) =>
    call("files_move", { items: [{ from, to }], copy });
  expect(await move("files/a.pdf", "Results/")).toContain("Moved files/a.pdf to Results/a.pdf");
  expect(await move("files/b.pdf", "Results/2026/december.pdf")).toContain(
    "Results/2026/december.pdf",
  );
  expect(await move("files/c.pdf", "Results", true)).toContain(
    "Copied files/c.pdf to Results/c.pdf",
  );
  expect(existsSync(join(alpha, "files", "c.pdf"))).toBe(true);
  expect(readdirSync(join(alpha, "Results")).toSorted()).toEqual(["2026", "a.pdf", "c.pdf"]);
  expect(await move("files/c.pdf", "Results/a.pdf")).toContain("nothing is overwritten");
  expect(await move("files/c.pdf", "Results/a.pdf", true)).toContain("nothing is overwritten");
  expect(readFileSync(join(alpha, "Results", "a.pdf"), "utf8")).toBe("a.pdf");
  expect(await move("Results/a.pdf", "Results/A.pdf")).toContain("Moved");
  symlinkSync(join(alpha, "memory"), join(alpha, "files", "notes"));
  symlinkSync(join(root, "host.txt"), join(alpha, "files", "leak.txt"));
  for (const [from, to, why] of [
    ["files/c.pdf", "AGENTS.md", MANAGED],
    ["files/c.pdf", "agents.md", MANAGED],
    ["files/c.pdf", "Memory/x.md", MANAGED],
    ["files/c.pdf", "files/opencode.json", MANAGED],
    ["files/c.pdf", ".claude/settings.json", MANAGED],
    ["memory/MEMORY.md", "files/m.md", MANAGED],
    ["files/c.pdf", "../beta/c.pdf", OUTSIDE_FOLDER],
    ["files/c.pdf", "files/notes/c.pdf", OUTSIDE_FOLDER],
    ["files/leak.txt", "files/mine.txt", "a link"],
    ["files", "Results/files", "stays where it is"],
    ["results", "files/results", "stays where it is"],
    ["files/gone.pdf", "files/x.pdf", "no such file"],
  ] as const)
    expect([from, to, await move(from, to)]).toEqual([from, to, expect.stringContaining(why)]);
  expect(readFileSync(join(alpha, "memory", "MEMORY.md"), "utf8")).toBe("- likes tea\n");
  expect(readdirSync(join(alpha, "memory"))).toEqual(["MEMORY.md"]);
  // One failure among several leaves the others done, and says which failed.
  const mixed = await call("files_move", {
    items: [
      { from: "files/gone.pdf", to: "Results/" },
      { from: "files/c.pdf", to: "Results/c2.pdf" },
    ],
  });
  expect(mixed).toContain("Not done, files/gone.pdf: there is no such file.");
  expect(mixed).toContain("Moved files/c.pdf to Results/c2.pdf");
});

test("files_delete keeps what it removes for 30 days, and files_move brings it back", async () => {
  const { alpha, options } = layout();
  const call = toolsFor(alpha, options);
  const today = dayOf(Date.now());
  mkdirSync(join(alpha, ".trash", "2026-01-01"), { recursive: true });
  writeFileSync(join(alpha, "Results", "a.pdf"), "a");
  writeFileSync(join(alpha, "files", "a.pdf"), "b");
  const deleted = await call("files_delete", { paths: ["Results/a.pdf", "files/a.pdf"] });
  expect(deleted).toContain(`.trash/${today}/a.pdf`);
  expect(deleted).toContain(`.trash/${today}/a (2).pdf`);
  expect(readdirSync(join(alpha, ".trash"))).toEqual([today]);
  expect(readdirSync(join(alpha, "Results"))).toEqual([]);
  const back = await call("files_move", {
    items: [{ from: `.trash/${today}/a.pdf`, to: "Results/" }],
  });
  expect(back).toContain("Moved");
  expect(readFileSync(join(alpha, "Results", "a.pdf"), "utf8")).toBe("a");
  for (const path of [
    "AGENTS.md",
    "memory",
    "Memory/MEMORY.md",
    "files",
    "Results",
    ".trash",
    "../x",
  ])
    expect([path, await call("files_delete", { paths: [path] })]).toEqual([
      path,
      expect.stringContaining("failed: Not done"),
    ]);
  expect(existsSync(join(alpha, "memory", "MEMORY.md"))).toBe(true);
});
