import { formatRef, parseRef, sameRef } from "./refs.js";
import {
  WORK_LIMITS,
  type WorkLink,
  type WorkNeed,
  type WorkOp,
  type WorkRecord,
} from "./shared.js";

export type WorkErrorCode = "work_limit" | "work_invalid";

/** A refused work op. The message is a plain reason shown to the agent or app. */
export class WorkError extends Error {
  constructor(
    readonly code: WorkErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "WorkError";
  }
}

function codePoints(value: string): number {
  return Array.from(value).length;
}

function trimmedTitle(raw: unknown, what: string): string {
  const title = typeof raw === "string" ? raw.trim() : "";
  if (!title) throw new WorkError("work_invalid", `A ${what}'s title can't be empty`);
  if (codePoints(title) > WORK_LIMITS.title)
    throw new WorkError(
      "work_limit",
      `A ${what}'s title can be at most ${WORK_LIMITS.title} characters`,
    );
  return title;
}

function trimmedDetail(raw: unknown): string | undefined {
  if (raw === undefined) return undefined;
  if (typeof raw !== "string") throw new WorkError("work_invalid", "A need's detail must be text");
  const detail = raw.trim();
  if (!detail) return undefined;
  if (codePoints(detail) > WORK_LIMITS.detail)
    throw new WorkError(
      "work_limit",
      `A need's detail can be at most ${WORK_LIMITS.detail} characters`,
    );
  return detail;
}

function optionalText(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string") throw new WorkError("work_invalid", "Expected text");
  return value || undefined;
}

function findLink(links: readonly WorkLink[], ref: string): WorkLink | undefined {
  return links.find((link) => sameRef(link.ref, ref));
}

function linkRef(input: unknown): string | null {
  if (typeof input !== "string") return null;
  const parsed = parseRef(input);
  return parsed ? formatRef(parsed.repo, parsed.number) : null;
}

function resolveParent(
  links: readonly WorkLink[],
  parentInput: string | undefined,
  ref: string,
): string | undefined {
  if (parentInput === undefined) return undefined;
  const parentRef = linkRef(parentInput);
  if (!parentRef)
    throw new WorkError(
      "work_invalid",
      "That isn't a valid parent issue or pull request reference",
    );
  if (sameRef(parentRef, ref))
    throw new WorkError("work_invalid", "A link can't be nested under itself");
  const linked = findLink(links, parentRef);
  if (!linked) throw new WorkError("work_invalid", "Link the parent first");
  // Walk the parent's ancestors: reaching this ref would close a loop.
  let cursor: WorkLink | undefined = linked;
  const seen = new Set<string>();
  while (cursor) {
    if (sameRef(cursor.ref, ref))
      throw new WorkError("work_invalid", "That parent would create a cycle");
    if (!cursor.parent || seen.has(cursor.parent.toLowerCase())) break;
    seen.add(cursor.parent.toLowerCase());
    cursor = findLink(links, cursor.parent);
  }
  return linked.ref;
}

function mergeLink(
  existing: WorkLink,
  op: Extract<WorkOp, { op: "work.link" }>,
  title: string,
  parent: string | undefined,
): WorkLink {
  const messageID = optionalText(op.link.messageID);
  const callID = optionalText(op.link.callID);
  const agent = optionalText(op.link.agent);
  // Re-linking updates the title and parent: omitting parent makes the link top-level again.
  const { parent: _previous, ...rest } = existing;
  return {
    ...rest,
    kind: op.link.kind,
    title,
    ...(parent === undefined ? {} : { parent }),
    ...(existing.messageID || !messageID ? {} : { messageID }),
    ...(existing.callID || !callID ? {} : { callID }),
    ...(existing.agent || !agent ? {} : { agent }),
  };
}

function applyLink(links: WorkLink[], op: Extract<WorkOp, { op: "work.link" }>, now: number) {
  if (op.link.kind !== "issue" && op.link.kind !== "pr")
    throw new WorkError("work_invalid", "A link must be an issue or a pull request");
  const ref = linkRef(op.link.ref);
  if (!ref)
    throw new WorkError(
      "work_invalid",
      "That isn't a valid GitHub issue or pull request reference",
    );
  const title = trimmedTitle(op.link.title, "link");
  const parent = resolveParent(links, op.link.parent, ref);
  const existingIndex = links.findIndex((link) => sameRef(link.ref, ref));
  if (existingIndex >= 0) {
    links[existingIndex] = mergeLink(links[existingIndex]!, op, title, parent);
    return;
  }
  if (links.length >= WORK_LIMITS.links)
    throw new WorkError("work_limit", `A session can have at most ${WORK_LIMITS.links} links`);
  const messageID = optionalText(op.link.messageID);
  const callID = optionalText(op.link.callID);
  const agent = optionalText(op.link.agent);
  links.push({
    ref,
    kind: op.link.kind,
    ...(parent === undefined ? {} : { parent }),
    title,
    added: now,
    ...(messageID ? { messageID } : {}),
    ...(callID ? { callID } : {}),
    ...(agent ? { agent } : {}),
  });
}

function applyUnlink(links: WorkLink[], op: Extract<WorkOp, { op: "work.unlink" }>) {
  if (typeof op.ref !== "string") throw new WorkError("work_invalid", "The ref must be text");
  const ref = linkRef(op.ref);
  if (!ref) return;
  const removed = new Set<string>([ref.toLowerCase()]);
  for (let changed = true; changed;) {
    changed = false;
    for (const link of links) {
      const key = link.ref.toLowerCase();
      if (removed.has(key) || !link.parent) continue;
      if (removed.has(link.parent.toLowerCase())) {
        removed.add(key);
        changed = true;
      }
    }
  }
  for (let index = links.length - 1; index >= 0; index--)
    if (removed.has(links[index]!.ref.toLowerCase())) links.splice(index, 1);
}

function applyNeedAdd(needs: WorkNeed[], op: Extract<WorkOp, { op: "needs.add" }>, now: number) {
  const { id, messageID, callID } = op.need;
  if (typeof id !== "string" || !id.trim())
    throw new WorkError("work_invalid", "A need needs an id");
  if (typeof messageID !== "string" || !messageID || typeof callID !== "string" || !callID)
    throw new WorkError("work_invalid", "A need must record the tool call that raised it");
  const title = trimmedTitle(op.need.title, "need");
  const detail = trimmedDetail(op.need.detail);
  const agent = optionalText(op.need.agent);
  const existingIndex = needs.findIndex((need) => need.id === id);
  if (existingIndex >= 0) {
    const existing = needs[existingIndex]!;
    needs[existingIndex] = {
      id,
      title,
      ...(detail === undefined ? {} : { detail }),
      messageID,
      callID,
      created: existing.created,
      ...(agent ? { agent } : {}),
    };
    return;
  }
  if (needs.length >= WORK_LIMITS.needs)
    throw new WorkError("work_limit", `A session can have at most ${WORK_LIMITS.needs} open needs`);
  needs.push({
    id,
    title,
    ...(detail === undefined ? {} : { detail }),
    messageID,
    callID,
    created: now,
    ...(agent ? { agent } : {}),
  });
}

function applyNeedResolve(needs: WorkNeed[], op: Extract<WorkOp, { op: "needs.resolve" }>) {
  if (typeof op.id !== "string") throw new WorkError("work_invalid", "The need id must be text");
  const index = needs.findIndex((need) => need.id === op.id);
  if (index >= 0) needs.splice(index, 1);
}

/**
 * Pure op application: returns the next record and bumps `rev` once, as one successful write.
 * The input record is left untouched. Throws WorkError past a limit or on a bad op.
 */
export function applyOps(
  record: WorkRecord,
  ops: readonly WorkOp[],
  now: number = Date.now(),
): WorkRecord {
  const links = record.links.map((link) => ({ ...link }));
  const needs = record.needs.map((need) => ({ ...need }));
  for (const op of ops) {
    switch (op.op) {
      case "work.link":
        applyLink(links, op, now);
        break;
      case "work.unlink":
        applyUnlink(links, op);
        break;
      case "needs.add":
        applyNeedAdd(needs, op, now);
        break;
      case "needs.resolve":
        applyNeedResolve(needs, op);
        break;
      case "work.watch":
        // The contract commit only declares the op; the watch track implements it.
        throw new WorkError("work_invalid", "Watching isn't available yet");
      default: {
        const unknown: never = op;
        throw new WorkError("work_invalid", `Unknown work op: ${String(unknown)}`);
      }
    }
  }
  return { v: 1, sessionID: record.sessionID, rev: record.rev + 1, links, needs };
}
