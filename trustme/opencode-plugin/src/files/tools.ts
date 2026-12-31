// files_list, files_move and files_delete (docs/trustme.md#files): an agent keeps its own folder in order, in any folder
// of it, where its computer's shell can only write a few. They run on the host, so each path is held to the folder, never
// through a link, and never to the files only Trustme changes. OpenCode's own read, write, edit, glob and grep do the rest.
import type { Plugin } from "@opencode/plugin";
import type { Info } from "@opencode/plugin/promise/tool";
import { readdir, realpath } from "node:fs/promises";
import { join } from "node:path";
import { folderParts, protectedPath } from "../ardia/files";
import { dayOf } from "../date";
import { isRecord } from "../record";
import { WRITABLE_FOLDERS } from "../sandbox/policy";
import { MANAGED, OUTSIDE_FOLDER } from "../sandbox/tools";
import { isAgentFolder, readAgentSettings } from "../settings/agents";
import type { TrustmeToolsOptions } from "../settings/options";
import {
  emptyOldTrash,
  LinkInPath,
  moveEntry,
  plainFolder,
  statOf,
  TRASH,
  TRASH_DAYS,
  trashEntry,
} from "./store";

const MAX_LISTED = 500;
const MAX_CHANGES = 100;
const pathSchema = (description: string) => ({
  type: "string",
  minLength: 1,
  maxLength: 1000,
  description,
});

const reply = (text: string) => ({ content: [{ type: "text" as const, text }] });
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);

function size(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

/** Why a change failed, in words the model can act on. */
function reason(error: unknown): string {
  if (error instanceof LinkInPath) return OUTSIDE_FOLDER;
  const code = error instanceof Error && "code" in error ? error.code : undefined;
  if (code === "ELOOP") return OUTSIDE_FOLDER;
  if (code === "ENOENT") return "there is no such file.";
  if (code === "EEXIST")
    return "something with that name is already there, and nothing is overwritten.";
  if (code === "EINVAL") return "a folder can't move into itself.";
  if (code === "EISDIR") return "only files can be copied, not folders.";
  return error instanceof Error ? error.message : String(error);
}

export function createFileTools(ctx: Plugin.Context, options: TrustmeToolsOptions): Info[] {
  const directory = ctx.location.directory;

  async function agentRoot(): Promise<string> {
    if (!(await isAgentFolder(options, directory)))
      throw new Error("The files tools work only in an agent's own folder.");
    return realpath(directory);
  }

  /** The parts of a path in the folder that an agent may change. */
  function changeable(root: string, value: unknown): string[] {
    if (typeof value !== "string" || !value.trim()) throw new Error("give a path.");
    let parts: string[];
    try {
      parts = folderParts(root, value.trim().replace(/\/+$/, ""));
    } catch {
      throw new Error(OUTSIDE_FOLDER);
    }
    if (protectedPath(parts)) throw new Error(MANAGED);
    return parts;
  }

  /** Runs each change on its own and reports every one; throws when none worked. */
  async function each(
    changes: readonly unknown[],
    run: (change: unknown) => Promise<string>,
    label: (change: unknown) => string,
  ) {
    if (changes.length === 0 || changes.length > MAX_CHANGES)
      throw new Error(`Give 1 to ${MAX_CHANGES} at a time.`);
    const lines: string[] = [];
    let done = 0;
    for (const change of changes)
      try {
        lines.push(await run(change));
        done++;
      } catch (error) {
        lines.push(`Not done, ${label(change)}: ${reason(error)}`);
      }
    if (done === 0) throw new Error(lines.join("\n"));
    return reply(lines.join("\n"));
  }

  /** The folders the computer shares stay where they are. */
  async function fixedFolders(root: string): Promise<Set<string>> {
    const { writableFolders = [] } = await readAgentSettings(options, root);
    return new Set(
      [...WRITABLE_FOLDERS, ...writableFolders, TRASH].map((name) => name.toLowerCase()),
    );
  }

  const files: Info = {
    name: "files_list",
    description:
      "List a folder of this agent's files with each file's size and when it last changed. Files people attach to a chat are in files/uploads/<day>/. Use it to see what there is before tidying, and to find the newest files.",
    input: {
      type: "object",
      properties: {
        path: pathSchema("The folder to list (default: the agent's whole folder)."),
        recursive: { type: "boolean", description: "Also list what is inside its folders." },
        sort: { type: "string", enum: ["name", "newest"], description: "Order (default name)." },
      },
      additionalProperties: false,
    },
    options: { codemode: false },
    async execute(raw: unknown) {
      const input = isRecord(raw) ? raw : {};
      const root = await agentRoot();
      const given = typeof input.path === "string" ? input.path.trim().replace(/\/+$/, "") : "";
      let parts: string[] = [];
      if (given && given !== "." && given !== root)
        try {
          parts = folderParts(root, given);
        } catch {
          throw new Error(OUTSIDE_FOLDER);
        }
      const found: { path: string; folder: boolean; size: number; changed: number }[] = [];
      let more = false;
      const walk = async (at: readonly string[]): Promise<void> => {
        const folder = await plainFolder(root, at, false);
        const names = (await readdir(folder)).filter((name) => !name.startsWith("."));
        for (const name of names.toSorted((a, b) => a.localeCompare(b))) {
          if (found.length >= MAX_LISTED) {
            more = true;
            return;
          }
          const info = await statOf(join(folder, name));
          // A link is skipped: it may lead out of the folder.
          if (!info || info.isSymbolicLink()) continue;
          const inside = [...at, name];
          found.push({
            path: inside.join("/"),
            folder: info.isDirectory(),
            size: info.size,
            changed: info.mtimeMs,
          });
          if (info.isDirectory() && input.recursive === true) await walk(inside);
        }
      };
      await walk(parts).catch((error: unknown) => {
        throw new Error(`${given || "."}: ${reason(error)}`);
      });
      if (input.sort === "newest") found.sort((a, b) => b.changed - a.changed);
      if (found.length === 0) return reply("Nothing is in this folder.");
      const lines = found.map((entry) =>
        entry.folder
          ? `${entry.path}/`
          : `${entry.path} · ${size(entry.size)} · ${dayOf(entry.changed)}`,
      );
      if (more) lines.push(`[the first ${MAX_LISTED} only: list one of the folders for the rest]`);
      return reply(lines.join("\n"));
    },
  };

  const move: Info = {
    name: "files_move",
    description:
      "Move, rename or copy files in this agent's folder, up to 100 at once; missing folders are made and nothing is overwritten. It works in every folder of the agent, also those commands can't write. To file an attachment, move it out of files/uploads. Folders move with their contents; only files can be copied.",
    input: {
      type: "object",
      properties: {
        items: {
          type: "array",
          minItems: 1,
          maxItems: MAX_CHANGES,
          items: {
            type: "object",
            properties: {
              from: pathSchema("The file or folder, such as files/uploads/2026-01-31/scan.pdf."),
              to: pathSchema(
                "Its new path with its name; end it with / to keep the name and only change the folder.",
              ),
            },
            required: ["from", "to"],
            additionalProperties: false,
          },
        },
        copy: { type: "boolean", description: "Copy instead of moving." },
      },
      required: ["items"],
      additionalProperties: false,
    },
    options: { codemode: false },
    async execute(raw: unknown) {
      const input = isRecord(raw) ? raw : {};
      const copy = input.copy === true;
      const root = await agentRoot();
      const fixed = await fixedFolders(root);
      return each(
        list(input.items),
        async (item) => {
          const { from: source, to: target } = isRecord(item) ? item : {};
          const from = changeable(root, source);
          let to = changeable(root, target);
          if (from.length === 1 && fixed.has(from[0].toLowerCase()))
            throw new Error("that folder itself stays where it is.");
          if (to[0].toLowerCase() === TRASH) throw new Error("use files_delete to delete.");
          const info = await statOf(
            join(await plainFolder(root, from.slice(0, -1), false), from.at(-1)!),
          );
          if (!info) throw new Error("there is no such file.");
          if (info.isSymbolicLink()) throw new Error("that is a link, not a file.");
          if (copy && !info.isFile()) throw new Error("only files can be copied, not folders.");
          const there = await statOf(
            join(await plainFolder(root, to.slice(0, -1), false), to.at(-1)!),
          );
          const intoFolder = there?.isDirectory() === true && there.ino !== info.ino;
          if (intoFolder || String(target).trim().endsWith("/"))
            to = changeable(root, [...to, from.at(-1)!].join("/"));
          await moveEntry(root, from, to, copy);
          return `${copy ? "Copied" : "Moved"} ${from.join("/")} to ${to.join("/")}`;
        },
        (item) => (isRecord(item) ? String(item.from) : "an item"),
      );
    },
  };

  const remove: Info = {
    name: "files_delete",
    description: `Delete files or folders in this agent's folder, up to 100 at once. They go to ${TRASH}/<day>/ for ${TRASH_DAYS} days, and files_move brings one back. Delete only what someone asked to delete.`,
    input: {
      type: "object",
      properties: {
        paths: {
          type: "array",
          minItems: 1,
          maxItems: MAX_CHANGES,
          items: pathSchema("A file or folder of this agent."),
        },
      },
      required: ["paths"],
      additionalProperties: false,
    },
    options: { codemode: false },
    async execute(raw: unknown) {
      const input = isRecord(raw) ? raw : {};
      const root = await agentRoot();
      const fixed = await fixedFolders(root);
      const result = await each(
        list(input.paths),
        async (path) => {
          const parts = changeable(root, path);
          if (parts.length === 1 && fixed.has(parts[0].toLowerCase()))
            throw new Error("that folder itself stays; delete what is in it.");
          if (parts[0].toLowerCase() === TRASH) throw new Error("it is deleted already.");
          return `Deleted ${parts.join("/")}; it is in ${await trashEntry(root, parts)}`;
        },
        String,
      );
      // The next delete tries again; this one is done either way.
      await emptyOldTrash(root).catch(() => undefined);
      return result;
    },
  };

  return [files, move, remove];
}
