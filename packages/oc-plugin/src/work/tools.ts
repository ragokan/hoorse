import type { Context } from "@opencode/plugin/promise/plugin";
import { Error as ToolError, type Info } from "@opencode/plugin/promise/tool";
import { randomBytes } from "node:crypto";
import { isRecord } from "../shared/record.js";
import { ghStatus, resolveRef, type GhFailure, type ResolvedRef } from "./gh.js";
import { githubRemote } from "./git.js";
import { WorkError } from "./ops.js";
import { formatRef, parseRef, sameRef, type ParsedRef } from "./refs.js";
import {
  WATCH_EVENTS,
  WORK_LIMITS,
  type WatchEvent,
  type WorkLink,
  type WorkOp,
} from "./shared.js";
import { applyWorkOpsTracked } from "./writer.js";

const NEEDS_USER_DESCRIPTION =
  "Put something the user really needs to read or do in the Attention section of their Work card, and keep working: a sign-in, a secret, a manual step, or a finding that changes their plan. It sends no notification and shows no badge, so use it rarely. It stays until resolved. Never for questions or progress: ask with the question tool. Call needs_user_done when it is done or no longer applies.";

/** The tools `createWorkTools` defines; a subagent's requests drop them (`registerWorkRootOnly`). */
export const WORK_TOOL_NAMES = ["needs_user", "needs_user_done", "edit_work_items"] as const;

function refuse(message: string): never {
  throw new ToolError({ message });
}

function field(input: unknown, name: string): string | undefined {
  if (typeof input !== "object" || input === null || Array.isArray(input)) return undefined;
  const value = (input as Record<string, unknown>)[name];
  return typeof value === "string" ? value : undefined;
}

function optionalField(input: unknown, name: string): string | undefined {
  if (typeof input !== "object" || input === null || Array.isArray(input)) return undefined;
  const value = (input as Record<string, unknown>)[name];
  if (value === undefined) return undefined;
  return typeof value === "string" ? value : refuse(`Expected ${name} to be text`);
}

function toolSignal(context: { signal: AbortSignal }): AbortSignal {
  return AbortSignal.any([context.signal, AbortSignal.timeout(20_000)]);
}

async function workWrite<T>(
  sessionID: string,
  ops: WorkOp[],
  signal: AbortSignal,
  storage: Context["storage"],
  run: (written: Awaited<ReturnType<typeof applyWorkOpsTracked>>) => T,
  tolerant = false,
): Promise<T> {
  let written: Awaited<ReturnType<typeof applyWorkOpsTracked>>;
  try {
    written = await applyWorkOpsTracked(sessionID, ops, signal, storage, tolerant);
  } catch (error) {
    if (error instanceof WorkError) refuse(error.message);
    if (
      typeof error === "object" &&
      error !== null &&
      (error as { _tag?: unknown })._tag === "SessionNotFoundError"
    )
      refuse("That session does not exist on this OpenCode host");
    throw error;
  }
  return run(written);
}

/** GitHub allows longer titles than a link stores; keep it within the limit, marked with an ellipsis. */
function linkTitle(title: string): string {
  const trimmed = title.trim();
  const points = Array.from(trimmed);
  if (points.length <= WORK_LIMITS.title) return trimmed;
  const head = points
    .slice(0, WORK_LIMITS.title - 1)
    .join("")
    .trimEnd();
  return `${head}…`;
}

function shortRepo(input: string): boolean {
  return /^#[1-9][0-9]*$/.test(input.trim());
}

const EDIT_WORK_ITEMS_DESCRIPTION =
  "Add, update and remove the GitHub issues and pull requests this session works on in its Work card, in one call. add takes refs (#123, owner/repo#123, or a github.com issue or pull request URL), each as text or as { ref, parent, watch }; the kind and title are read with gh. parent nests an item under another linked item or one added in the same call. Adding a ref that is already linked updates its title and parent; omitting watch keeps its watch and [] stops it. watch has the plugin report changes into this session, at most every 5 minutes: checks, review, comment, merge and close for a pull request; issues take comment and close. remove unlinks refs, and every item nested under them. The result lists what was added, updated, removed and refused, each refusal with its reason; a refused item does not stop the others.";

const REF_HELP = "#123, owner/repo#123, or a github.com issue or pull request URL.";

/** The most items one `edit_work_items` call adds, and the most it removes. */
const MOST_ITEMS = 20;

interface Item {
  ref: string;
  parent?: string;
  watch?: WatchEvent[];
}

interface Refusal {
  ref: string;
  reason: string;
}

/** An `add` entry that parsed and that gh found. */
interface Resolved extends Item {
  parsed: ParsedRef;
  parentRef?: string;
  found: ResolvedRef;
}

function listField(input: unknown, name: string): unknown[] {
  const value = isRecord(input) ? input[name] : undefined;
  if (value === undefined) return [];
  if (!Array.isArray(value)) refuse(`${name} must be a list`);
  if (value.length > MOST_ITEMS) refuse(`${name} can hold at most ${MOST_ITEMS} items per call`);
  return value;
}

/** The items of `add`, trimmed; an entry that is neither a ref nor an object with one is refused. */
function readItems(entries: unknown[], refused: Refusal[]): Item[] {
  const items: Item[] = [];
  for (const entry of entries) {
    if (typeof entry === "string") items.push({ ref: entry.trim() });
    else if (!isRecord(entry) || typeof entry.ref !== "string")
      refused.push({ ref: "", reason: "Each item to add is a ref, or an object with a ref" });
    else if (entry.parent !== undefined && typeof entry.parent !== "string")
      refused.push({ ref: entry.ref, reason: "parent must be text" });
    else if (entry.watch !== undefined && !Array.isArray(entry.watch))
      refused.push({ ref: entry.ref, reason: "watch must be a list of events" });
    else
      items.push({
        ref: entry.ref.trim(),
        ...(entry.parent === undefined ? {} : { parent: entry.parent.trim() }),
        ...(entry.watch === undefined ? {} : { watch: entry.watch as WatchEvent[] }),
      });
  }
  return items;
}

/** The parsed ref, or the plain reason it can't be one. `remote` is the folder's `owner/repo` for #123. */
function parsedRef(text: string, remote: string | null): ParsedRef | string {
  if (shortRepo(text) && !remote)
    return "That's a short ref, but this folder has no GitHub remote; use owner/repo#123 instead";
  return (
    parseRef(text, remote ?? undefined) ??
    "That isn't a valid GitHub issue or pull request reference; use #123, owner/repo#123 or a GitHub URL"
  );
}

function ghReason(failure: GhFailure): string {
  if (failure.reason === "missing") return "gh isn't installed on this host";
  if (failure.reason === "signed-out") return "gh isn't signed in on this host";
  if (failure.reason === "not-found") return "That GitHub issue or pull request was not found";
  return failure.message || "GitHub could not be read";
}

/** Items in the order they link: an item's parent, when the call adds it too, comes before it. */
function parentsFirst(items: Resolved[]): Resolved[] {
  const ordered = new Set<Resolved>();
  // `seen` ends a loop of parents: the writer then refuses each of them with its own reason.
  const visit = (item: Resolved, seen: Set<Resolved>) => {
    if (ordered.has(item) || seen.has(item)) return;
    seen.add(item);
    const parent = items.find(
      (other) => other !== item && item.parentRef && sameRef(other.found.ref, item.parentRef),
    );
    if (parent) visit(parent, seen);
    ordered.add(item);
  };
  for (const item of items) visit(item, new Set());
  return [...ordered];
}

/** What an op of `edit_work_items` was for: the text it was given and, for an add, the item it links. */
interface Planned {
  input: string;
  add?: Resolved;
}

function describeEdit(
  planned: readonly Planned[],
  refused: readonly Refusal[],
  written?: Awaited<ReturnType<typeof applyWorkOpsTracked>>,
) {
  const added: ReturnType<typeof itemResult>[] = [];
  const updated: ReturnType<typeof itemResult>[] = [];
  const failed = [...refused];
  let removed: string[] = [];
  if (written) {
    const seen = new Set(written.before.links.map((link) => link.ref.toLowerCase()));
    planned.forEach((plan, index) => {
      const error = written.refused?.[index];
      if (error) return void failed.push({ ref: plan.input, reason: error.message });
      const add = plan.add;
      const link = add && written.after.links.find((entry) => sameRef(entry.ref, add.found.ref));
      if (!add || !link) return;
      (seen.has(link.ref.toLowerCase()) ? updated : added).push(itemResult(link, add.found.url));
      seen.add(link.ref.toLowerCase());
    });
    removed = written.before.links
      .filter((before) => !written.after.links.some((after) => sameRef(after.ref, before.ref)))
      .map((before) => before.ref);
  }
  return { added, updated, removed, refused: failed };
}

function itemResult(link: WorkLink, url: string) {
  return {
    ref: link.ref,
    kind: link.kind,
    title: link.title,
    url,
    ...(link.parent ? { parent: link.parent } : {}),
    ...(link.watch && link.watch.length > 0 ? { watch: link.watch } : {}),
  };
}

export function createWorkTools(ctx: Context): Info[] {
  return [
    {
      name: "needs_user",
      description: NEEDS_USER_DESCRIPTION,
      options: { codemode: false },
      input: {
        type: "object",
        properties: {
          title: {
            type: "string",
            description:
              "What the user really needs to read or do, or the finding that changes their plan, one line. Not a question.",
            minLength: 1,
            maxLength: WORK_LIMITS.title,
          },
          detail: {
            type: "string",
            description: "Optional context the user needs before acting.",
            maxLength: WORK_LIMITS.detail,
          },
        },
        required: ["title"],
        additionalProperties: false,
      },
      async execute(input, context) {
        // Empty and over-long titles and details are refused by applyOps (ops.ts), the one place
        // every writer shares; workWrite passes its message on.
        const title = field(input, "title")?.trim() ?? "";
        const detail = optionalField(input, "detail")?.trim();
        const id = `need_${randomBytes(8).toString("hex")}`;
        const agent = context.agent;
        const op: WorkOp = {
          op: "needs.add",
          need: {
            id,
            title,
            ...(detail ? { detail } : {}),
            messageID: context.messageID,
            callID: context.id,
            ...(agent ? { agent } : {}),
          },
        };
        const signal = toolSignal(context);
        await workWrite(context.sessionID, [op], signal, ctx.storage, () => undefined);
        return { content: JSON.stringify({ id }), metadata: { id } };
      },
    },
    {
      name: "needs_user_done",
      description:
        "Resolve a needs_user item you flagged once it is answered or no longer applies. Pass the id needs_user returned. An unknown or already resolved id is not an error.",
      options: { codemode: false },
      input: {
        type: "object",
        properties: {
          id: { type: "string", description: "The id returned by needs_user.", minLength: 1 },
        },
        required: ["id"],
        additionalProperties: false,
      },
      async execute(input, context) {
        const id = field(input, "id")?.trim() ?? "";
        if (!id) refuse("Provide the id returned by needs_user");
        const signal = toolSignal(context);
        const resolved = await workWrite(
          context.sessionID,
          [{ op: "needs.resolve", id }],
          signal,
          ctx.storage,
          (written) =>
            written.before.needs.some((need) => need.id === id) &&
            !written.after.needs.some((need) => need.id === id),
        );
        return { content: JSON.stringify({ resolved }), metadata: { resolved } };
      },
    },
    {
      name: "edit_work_items",
      description: EDIT_WORK_ITEMS_DESCRIPTION,
      options: { codemode: false },
      input: {
        type: "object",
        properties: {
          add: {
            type: "array",
            description:
              "Issues and pull requests to link, or to update when already linked. Each is a ref, or an object with a ref, an optional parent and an optional watch.",
            maxItems: MOST_ITEMS,
            items: {
              anyOf: [
                { type: "string", description: REF_HELP, minLength: 1 },
                {
                  type: "object",
                  properties: {
                    ref: { type: "string", description: REF_HELP, minLength: 1 },
                    parent: {
                      type: "string",
                      description:
                        "Optional ref of an already linked item, or of one added in this call, to nest this one under.",
                      minLength: 1,
                    },
                    watch: {
                      type: "array",
                      description:
                        "Events to report into this session, at most every 5 minutes. Issues take comment and close; [] stops watching.",
                      items: { enum: [...WATCH_EVENTS] },
                      uniqueItems: true,
                    },
                  },
                  required: ["ref"],
                  additionalProperties: false,
                },
              ],
            },
          },
          remove: {
            type: "array",
            description:
              "Refs to unlink, along with every item nested under them. A ref that is not linked is skipped.",
            maxItems: MOST_ITEMS,
            items: { type: "string", description: REF_HELP, minLength: 1 },
          },
        },
        additionalProperties: false,
      },
      async execute(input, context) {
        const adding = listField(input, "add");
        const removing = listField(input, "remove");
        if (adding.length === 0 && removing.length === 0)
          refuse("Nothing to do: pass add, remove or both");
        const signal = toolSignal(context);
        const refused: Refusal[] = [];
        const items = readItems(adding, refused);
        const removeRefs: string[] = [];
        for (const entry of removing) {
          if (typeof entry === "string") removeRefs.push(entry.trim());
          else refused.push({ ref: "", reason: "Each ref to remove is text" });
        }
        const everyRef = [...items.flatMap((item) => [item.ref, item.parent ?? ""]), ...removeRefs];
        const remote = everyRef.some(shortRepo)
          ? await githubRemote(ctx.location.directory, signal)
          : null;

        const ops: WorkOp[] = [];
        // What each op is for, by its place in `ops`: the text it was given and, for an add, its link.
        const planned: Planned[] = [];
        for (const text of removeRefs) {
          const parsed = parsedRef(text, remote);
          if (typeof parsed === "string") refused.push({ ref: text, reason: parsed });
          else {
            ops.push({ op: "work.unlink", ref: formatRef(parsed.repo, parsed.number) });
            planned.push({ input: text });
          }
        }

        const parsedItems: (Item & { parsed: ParsedRef; parentRef?: string })[] = [];
        for (const item of items) {
          const parsed = parsedRef(item.ref, remote);
          if (typeof parsed === "string") {
            refused.push({ ref: item.ref, reason: parsed });
            continue;
          }
          let parentRef: string | undefined;
          if (item.parent !== undefined) {
            const parent = parseRef(item.parent, remote ?? parsed.repo);
            if (!parent) {
              refused.push({
                ref: item.ref,
                reason: "That isn't a valid parent issue or pull request reference",
              });
              continue;
            }
            parentRef = formatRef(parent.repo, parent.number);
          }
          parsedItems.push({ ...item, parsed, ...(parentRef ? { parentRef } : {}) });
        }
        const status = parsedItems.length > 0 ? await ghStatus(signal) : "ok";
        const found = await Promise.all(
          parsedItems.map((item) =>
            status === "ok" ? resolveRef(item.parsed, signal) : undefined,
          ),
        );
        const resolved: Resolved[] = [];
        parsedItems.forEach((item, index) => {
          const read = found[index];
          if (read?.ok) resolved.push({ ...item, found: read.value });
          else if (read) refused.push({ ref: item.ref, reason: ghReason(read) });
          else
            refused.push({
              ref: item.ref,
              reason: `gh isn't ${status === "missing" ? "installed" : "signed in"} on this host`,
            });
        });
        for (const item of parentsFirst(resolved)) {
          ops.push({
            op: "work.link",
            link: {
              ref: item.found.ref,
              kind: item.found.kind,
              title: linkTitle(item.found.title),
              ...(item.parentRef ? { parent: item.parentRef } : {}),
              ...(item.watch === undefined ? {} : { watch: item.watch }),
              messageID: context.messageID,
              callID: context.id,
              ...(context.agent ? { agent: context.agent } : {}),
            },
          });
          planned.push({ input: item.ref, add: item });
        }

        const result =
          ops.length === 0
            ? describeEdit(planned, refused)
            : await workWrite(
                context.sessionID,
                ops,
                signal,
                ctx.storage,
                (written) => describeEdit(planned, refused, written),
                true,
              );
        return {
          content: JSON.stringify(result),
          metadata: {
            added: result.added.map((entry) => entry.ref),
            updated: result.updated.map((entry) => entry.ref),
            removed: result.removed,
            refused: result.refused.length,
          },
        };
      },
    },
  ];
}
