// Which tools an agent with a computer may call, and where their paths and addresses may point
// (docs/trustme.md#agent-computers). Everything not listed is refused: a tool added later stays off until someone
// checks where it reaches.
import { relative, resolve, sep } from "node:path";
import { protectedPath } from "../ardia/files";
import { isRecord } from "../record";
import { type Resolve, urlRefusal } from "./network";
import { patchPaths, realTarget, staysInside, within } from "./policy";

/** Tools that act inside the agent's folder, in its computer, or through one of Trustme's own services. */
const ALLOWED = new Set([
  // OpenCode: the shell runs in the computer; the file tools are held to the folder below.
  "shell",
  "read",
  "write",
  "edit",
  "patch",
  "glob",
  "grep",
  "question",
  "todowrite",
  "skill",
  "subagent",
  "cancel",
  "classify",
  "request_secret",
  "websearch",
  "webfetch",
  "generate_image",
  "generate_video",
  // opencode-improved: subagents stay in the same folder, so in the same computer.
  "subagent_send",
  "subagent_status",
  "subagent_wait",
  "subagent_list",
  "subagent_cancel",
  "subagent_archive",
  "needs_user",
  "needs_user_done",
  // Trustme's plugin.
  "render_spec",
  "show_widget",
  "edit_widget",
  "read_me",
  "show_image",
  // These hold every path to the folder themselves (src/files/tools.ts).
  "files_list",
  "files_move",
  "files_delete",
  "memory_add",
  "memory_read",
  "memory_remove",
  "memory_search",
  "memory_update",
  "dashboard_card_set",
  "dashboard_card_remove",
  "message_agent",
  "browser_act",
  "gmail_search_threads",
  "gmail_read_thread",
  "gmail_list_labels",
  "gmail_list_drafts",
  "gmail_list_filters",
  "gmail_create_draft",
  "gmail_create_label",
  "gmail_create_filter",
  "gmail_send_draft",
  "gmail_send_message",
  "calendar_list_calendars",
  "calendar_list_events",
  "calendar_search_events",
  "calendar_create_event",
]);

/** The input fields that name a file (or, for the media tools, a file or a web address), per tool. */
const PATH_FIELDS: Record<string, readonly string[]> = {
  read: ["path", "filePath"],
  write: ["path", "filePath"],
  edit: ["path", "filePath"],
  glob: ["path"],
  grep: ["path"],
  generate_image: ["path", "images"],
  generate_video: ["path", "start", "end", "references"],
  show_image: ["paths"],
};

/** The fields whose file is written: only Trustme writes instructions, settings and memory. */
const WRITTEN_FIELDS: Record<string, readonly string[]> = {
  write: ["path", "filePath"],
  edit: ["path", "filePath"],
  generate_image: ["path"],
  generate_video: ["path"],
};

const record = (value: unknown): Record<string, unknown> => (isRecord(value) ? value : {});

const strings = (value: unknown): string[] =>
  (Array.isArray(value) ? value : [value]).filter(
    (item): item is string => typeof item === "string" && item.trim() !== "",
  );

const isUrl = (value: string) =>
  /^[a-z][a-z0-9+.-]*:\/\//i.test(value) || value.startsWith("data:");

/** Plain words the model passes on to the household when a call is refused. */
export const OUTSIDE_FOLDER =
  "That is outside this agent's folder. Agents can only use the files in their own folder.";
export const MANAGED =
  "Only Trustme changes that file: it holds the agent's instructions, settings or memories.";
/** OpenCode downloads generate_image's web pictures on the host and follows redirects unchecked; the computer can't. */
export const PICTURE_URL =
  "Download web pictures in the agent's computer first (for example curl -o files/picture.jpg URL), then pass that file.";

/** Whether `path` (in `folder`, a real path) names one of the files only Trustme writes, or leads to one by a link. */
function managed(path: string, folder: string): boolean {
  return [resolve(folder, path), realTarget(path, folder)].some(
    (target) =>
      target !== undefined &&
      target !== folder &&
      within(folder, target) &&
      protectedPath(relative(folder, target).split(sep)),
  );
}

/** Why a call is refused, or undefined when it may run. `folder` is the agent's real folder. */
export async function refusal(
  tool: string,
  input: unknown,
  folder: string,
  resolveHost?: Resolve,
): Promise<string | undefined> {
  if (!ALLOWED.has(tool))
    return `The ${tool} tool isn't available to agents: they work only in their own folder and computer.`;
  const fields = record(input);
  const values = (PATH_FIELDS[tool] ?? []).flatMap((field) => strings(fields[field]));
  const paths = values.filter((value) => !isUrl(value));
  const written = (WRITTEN_FIELDS[tool] ?? []).flatMap((field) => strings(fields[field]));
  if (tool === "patch" && typeof fields.patchText === "string") {
    paths.push(...patchPaths(fields.patchText));
    written.push(...patchPaths(fields.patchText));
  }
  for (const path of paths) if (!staysInside(path, folder)) return OUTSIDE_FOLDER;
  for (const path of written) if (managed(path, folder)) return MANAGED;
  const urls = values.filter(isUrl);
  if (tool === "generate_image" && urls.some((url) => !url.startsWith("data:"))) return PICTURE_URL;
  // The video provider downloads these itself, away from this host; they are still held to the public internet.
  for (const url of urls)
    if (!url.startsWith("data:")) {
      const why = await urlRefusal(url, resolveHost);
      if (why) return why;
    }
  // webfetch checks its own addresses, pinning each (webfetch.ts).
  return undefined;
}
