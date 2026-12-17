import type { Context } from "@opencode/plugin/promise/plugin";
import { Error as ToolError, type Info } from "@opencode/plugin/promise/tool";
import { randomBytes } from "node:crypto";
import { ghStatus, resolveRef, type GhFailure } from "./gh.js";
import { githubRemote } from "./git.js";
import { WorkError } from "./ops.js";
import { formatRef, parseRef, sameRef } from "./refs.js";
import { WATCH_EVENTS, WORK_LIMITS, type WatchEvent, type WorkOp } from "./shared.js";
import { applyWorkOpsTracked } from "./writer.js";

const NEEDS_USER_DESCRIPTION =
  "Flag something only the user can do (a sign-in, a secret, a manual step) or a finding that changes their plan (a wrong premise, a risk, a blocker ahead), and keep working. It stays in the user's Work card until resolved. Not for questions: ask a choice, a decision, an approval or a preference with the question tool. Call needs_user_done when it is done or no longer applies.";

/** The tools `createWorkTools` defines; a subagent's requests drop them (`registerWorkRootOnly`). */
export const WORK_TOOL_NAMES = [
  "needs_user",
  "needs_user_done",
  "work_link",
  "work_unlink",
] as const;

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

function watchField(input: unknown): WatchEvent[] | undefined {
  if (typeof input !== "object" || input === null || Array.isArray(input)) return undefined;
  const value = (input as Record<string, unknown>).watch;
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) refuse("watch must be a list of events");
  return value as WatchEvent[];
}

function tooLong(value: string, limit: number): boolean {
  return Array.from(value).length > limit;
}

function toolSignal(context: { signal: AbortSignal }): AbortSignal {
  return AbortSignal.any([context.signal, AbortSignal.timeout(20_000)]);
}

function describeGhFailure(failure: GhFailure): never {
  if (failure.reason === "missing") refuse("gh isn't installed on this host");
  if (failure.reason === "signed-out") refuse("gh isn't signed in on this host");
  if (failure.reason === "not-found") refuse("That GitHub issue or pull request was not found");
  refuse(failure.message || "GitHub could not be read");
}

async function workWrite<T>(
  sessionID: string,
  ops: WorkOp[],
  signal: AbortSignal,
  storage: Context["storage"],
  run: (written: Awaited<ReturnType<typeof applyWorkOpsTracked>>) => T,
): Promise<T> {
  let written: Awaited<ReturnType<typeof applyWorkOpsTracked>>;
  try {
    written = await applyWorkOpsTracked(sessionID, ops, signal, storage);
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

async function defaultRepoFor(
  input: string,
  folder: string,
  signal: AbortSignal,
): Promise<string | undefined> {
  if (!shortRepo(input)) return undefined;
  const remote = await githubRemote(folder, signal);
  if (!remote)
    refuse("That's a short ref, but this folder has no GitHub remote; use owner/repo#123 instead");
  return remote;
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
              "What only the user can do, or what you found that changes their plan, one line. Not a question.",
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
        const rawTitle = field(input, "title")?.trim() ?? "";
        if (!rawTitle) refuse("A need's title can't be empty");
        if (tooLong(rawTitle, WORK_LIMITS.title))
          refuse(`A need's title can be at most ${WORK_LIMITS.title} characters`);
        const rawDetail = optionalField(input, "detail")?.trim();
        if (rawDetail && tooLong(rawDetail, WORK_LIMITS.detail))
          refuse(`A need's detail can be at most ${WORK_LIMITS.detail} characters`);
        const id = `need_${randomBytes(8).toString("hex")}`;
        const agent = context.agent;
        const op: WorkOp = {
          op: "needs.add",
          need: {
            id,
            title: rawTitle,
            ...(rawDetail ? { detail: rawDetail } : {}),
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
      name: "work_link",
      description:
        "Link a GitHub issue or pull request to this session's Work card. Accepts #123 (the folder's GitHub remote), owner/repo#123, or a GitHub issue or pull request URL. Resolves kind and title with gh; linking an existing ref updates its title and parent. Pass parent to nest the link under another linked item. Pass watch to have the plugin report changes into this session, at most every 5 minutes: checks, review, comment, merge and close for a pull request; issues take comment and close. Omitting watch keeps an existing link's watch; [] stops watching.",
      options: { codemode: false },
      input: {
        type: "object",
        properties: {
          ref: {
            type: "string",
            description: "#123, owner/repo#123, or a github.com issue or pull request URL.",
            minLength: 1,
          },
          parent: {
            type: "string",
            description: "Optional ref of an already linked parent item.",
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
      async execute(input, context) {
        const rawRef = field(input, "ref")?.trim() ?? "";
        if (!rawRef) refuse("That isn't a valid GitHub issue or pull request reference");
        const rawParent = optionalField(input, "parent")?.trim();
        if (rawParent !== undefined && !rawParent)
          refuse("That isn't a valid parent issue or pull request reference");
        const watch = watchField(input);
        const signal = toolSignal(context);
        const folder = ctx.location.directory;
        const defaultRepo = await defaultRepoFor(rawRef, folder, signal);
        const parsed = parseRef(rawRef, defaultRepo);
        if (!parsed)
          refuse(
            "That isn't a valid GitHub issue or pull request reference; use #123, owner/repo#123 or a GitHub URL",
          );
        let parentRef: string | undefined;
        if (rawParent !== undefined) {
          const parentParsed = parseRef(rawParent, defaultRepo ?? parsed.repo);
          if (!parentParsed) refuse("That isn't a valid parent issue or pull request reference");
          parentRef = formatRef(parentParsed.repo, parentParsed.number);
        }
        const status = await ghStatus(signal);
        if (status !== "ok")
          refuse(`gh isn't ${status === "missing" ? "installed" : "signed in"} on this host`);
        const resolved = await resolveRef(parsed, signal);
        if (!resolved.ok) describeGhFailure(resolved);
        const canonical = resolved.value.ref;
        if (parentRef && sameRef(parentRef, canonical))
          refuse("A link can't be nested under itself");
        const op: WorkOp = {
          op: "work.link",
          link: {
            ref: canonical,
            kind: resolved.value.kind,
            title: linkTitle(resolved.value.title),
            ...(parentRef ? { parent: parentRef } : {}),
            ...(watch === undefined ? {} : { watch }),
            messageID: context.messageID,
            callID: context.id,
            ...(context.agent ? { agent: context.agent } : {}),
          },
        };
        return workWrite(context.sessionID, [op], signal, ctx.storage, (written) => {
          const link =
            written.after.links.find((entry) => sameRef(entry.ref, canonical)) ??
            written.after.links.at(-1);
          if (!link) refuse("The link was not recorded");
          const result = {
            ref: link.ref,
            kind: link.kind,
            title: link.title,
            url: resolved.value.url,
            ...(link.parent ? { parent: link.parent } : {}),
            ...(link.watch && link.watch.length > 0 ? { watch: link.watch } : {}),
          };
          return {
            content: JSON.stringify(result),
            metadata: {
              ref: link.ref,
              kind: link.kind,
              ...(link.parent ? { parent: link.parent } : {}),
            },
          };
        });
      },
    },
    {
      name: "work_unlink",
      description:
        "Remove a GitHub issue or pull request from this session's Work card, along with every link nested under it. An unlinked ref returns an empty removed list.",
      options: { codemode: false },
      input: {
        type: "object",
        properties: {
          ref: {
            type: "string",
            description: "#123, owner/repo#123, or a github.com issue or pull request URL.",
            minLength: 1,
          },
        },
        required: ["ref"],
        additionalProperties: false,
      },
      async execute(input, context) {
        const empty = { content: JSON.stringify({ removed: [] }), metadata: { removed: [] } };
        const rawRef = field(input, "ref")?.trim() ?? "";
        if (!rawRef) return empty;
        const signal = toolSignal(context);
        let defaultRepo: string | undefined;
        if (shortRepo(rawRef)) {
          // An unlinked or unaddressable ref is not an error: it simply removed nothing.
          defaultRepo = (await githubRemote(ctx.location.directory, signal)) ?? undefined;
        }
        const parsed = parseRef(rawRef, defaultRepo);
        if (!parsed) return empty;
        const canonical = formatRef(parsed.repo, parsed.number);
        return workWrite(
          context.sessionID,
          [{ op: "work.unlink", ref: canonical }],
          signal,
          ctx.storage,
          (written) => {
            const removed = written.before.links
              .filter(
                (before) => !written.after.links.some((after) => sameRef(after.ref, before.ref)),
              )
              .map((before) => before.ref);
            return { content: JSON.stringify({ removed }), metadata: { removed } };
          },
        );
      },
    },
  ];
}
