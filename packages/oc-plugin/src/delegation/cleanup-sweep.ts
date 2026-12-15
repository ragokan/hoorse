import type { SessionInfo } from "@opencode/client";
import type { Context } from "@opencode/plugin/promise/plugin";
import { isRecord } from "./values.js";

// Private admission limits, not archive-safety certificates. Native archive always reinspects.
export const cleanupLimits = {
  candidates: 32,
  preliminaryMembers: 32,
  archiveMembers: 32,
  creditGrant: 8,
};
const creditKey = "delegation/cleanup-work-credits";

export interface CleanupTree {
  size: number;
  eligible: boolean;
  members(): SessionInfo[];
}
type CleanupTrees = Map<string, CleanupTree | undefined>;

/** Summarize each branch once, without copying every overlapping historical tree. */
export function cleanupTrees(
  catalog: Map<string, SessionInfo>,
  eligible: (session: SessionInfo) => boolean,
) {
  const remaining = new Map<string, number>();
  const children = new Map<string, string[]>();
  const sizes = new Map<string, number>();
  const eligibility = new Map<string, boolean>();
  for (const session of catalog.values()) {
    remaining.set(session.id, 0);
    sizes.set(session.id, 1);
    eligibility.set(session.id, eligible(session));
  }
  for (const session of catalog.values()) {
    const parentID = session.parentID;
    if (parentID && remaining.has(parentID)) {
      remaining.set(parentID, remaining.get(parentID)! + 1);
      const siblings = children.get(parentID) ?? [];
      siblings.push(session.id);
      children.set(parentID, siblings);
    }
  }
  const ready = [...remaining].filter(([, count]) => count === 0).map(([id]) => id);
  for (const id of ready) {
    const parentID = catalog.get(id)!.parentID;
    if (!parentID || !remaining.has(parentID)) continue;
    sizes.set(parentID, sizes.get(parentID)! + sizes.get(id)!);
    eligibility.set(parentID, eligibility.get(parentID)! && eligibility.get(id)!);
    const count = remaining.get(parentID)! - 1;
    remaining.set(parentID, count);
    if (count === 0) ready.push(parentID);
  }
  const trees: CleanupTrees = new Map();
  for (const [id, count] of remaining) {
    if (count !== 0) {
      trees.set(id, undefined);
      continue;
    } // Cycles fail closed.
    let members: SessionInfo[] | undefined;
    trees.set(id, {
      size: sizes.get(id)!,
      eligible: eligibility.get(id)!,
      members() {
        if (members) return members;
        const ids = [id];
        for (const parent of ids) for (const child of children.get(parent) ?? []) ids.push(child);
        return (members = ids.map((member) => catalog.get(member)!));
      },
    });
  }
  return trees;
}

export function cleanupCursor(sessionID: string, trees: CleanupTrees) {
  return { sessionID, members: trees.get(sessionID)?.size ?? 0 };
}

type CleanupPosition = ReturnType<typeof cleanupCursor>;

function comparePosition(a: CleanupPosition, b: CleanupPosition) {
  if (a.members !== b.members) return b.members - a.members;
  if (a.sessionID === b.sessionID) return 0;
  return a.sessionID < b.sessionID ? -1 : 1;
}

export function rotateCleanup<T extends { sessionID: string }>(
  entries: T[],
  cursor: unknown,
  trees: CleanupTrees,
) {
  const sorted = entries
    .map((edge) => ({ edge, ...cleanupCursor(edge.sessionID, trees) }))
    .toSorted(comparePosition);
  const position =
    isRecord(cursor) && typeof cursor.members === "number" && typeof cursor.sessionID === "string"
      ? { members: cursor.members, sessionID: cursor.sessionID }
      : undefined;
  const next =
    position === undefined ? 0 : sorted.findIndex((entry) => comparePosition(entry, position) > 0);
  return (next <= 0 ? sorted : [...sorted.slice(next), ...sorted.slice(0, next)]).map(
    (entry) => entry.edge,
  );
}

export function unsettledCleanupTree(
  tree: CleanupTree | undefined,
  settled: Set<string>,
): tree is CleanupTree {
  // A rotated round can visit a descendant first. Defer its ancestor instead of rearchiving
  // that member from the catalog captured before the descendant's acknowledged archive.
  return (
    tree !== undefined &&
    (settled.size === 0 || !tree.members().some((session) => settled.has(session.id)))
  );
}

/** Credits buy work, never eligibility. FIFO newcomers cannot displace an older large tree. */
export async function admitCleanup<T extends { sessionID: string }>(
  ctx: Context,
  entries: T[],
  cursor: unknown,
  trees: CleanupTrees,
) {
  const oversized = new Map(
    entries
      .filter((edge) => {
        const tree = trees.get(edge.sessionID);
        return tree !== undefined && tree.eligible && tree.size * 2 > cleanupLimits.archiveMembers;
      })
      .map((edge) => [edge.sessionID, edge]),
  );
  const saved = await ctx.storage.get(creditKey);
  const ordinary = entries.filter(
    (edge) => (trees.get(edge.sessionID)?.size ?? 0) * 2 <= cleanupLimits.archiveMembers,
  );
  if (oversized.size === 0) {
    if (saved !== undefined) await ctx.storage.remove(creditKey);
    return {
      queue: rotateCleanup(ordinary, cursor, trees),
      isolated: false,
      preliminaryMembers: cleanupLimits.preliminaryMembers,
      archiveMembers: cleanupLimits.archiveMembers,
    };
  }
  const storedOrder = isRecord(saved) && Array.isArray(saved.order) ? saved.order : [];
  const order = [
    ...new Set(
      storedOrder.filter((id): id is string => typeof id === "string" && oversized.has(id)),
    ),
  ];
  const known = new Set(order);
  for (const id of oversized.keys()) if (!known.has(id)) order.push(id);
  const priorCredits =
    isRecord(saved) && Number.isSafeInteger(saved.credits) && Number(saved.credits) >= 0
      ? Number(saved.credits)
      : 0;
  const credits = priorCredits + cleanupLimits.creditGrant;
  const head = order[0]!;
  const members = trees.get(head)!.size;
  const cost = members * 3; // Preliminary + fresh inspection + fresh confirming inspection.
  if (credits >= cost) {
    await ctx.storage.set(creditKey, { credits: credits - cost, order: [...order.slice(1), head] });
    return {
      queue: [oversized.get(head)!],
      isolated: true,
      preliminaryMembers: members,
      archiveMembers: members * 2,
    };
  }
  await ctx.storage.set(creditKey, { credits, order });
  return {
    queue: rotateCleanup(ordinary, cursor, trees),
    isolated: false,
    preliminaryMembers: cleanupLimits.preliminaryMembers - cleanupLimits.creditGrant,
    archiveMembers: cleanupLimits.archiveMembers,
  };
}

export async function saveCleanupCursor(
  ctx: Context,
  cursor: unknown,
  last: string | undefined,
  admitted: number,
  pass: { isolated: boolean; queue: unknown[] },
  trees: CleanupTrees,
  signal: AbortSignal,
) {
  if (
    last !== undefined &&
    !pass.isolated &&
    (admitted < pass.queue.length || signal.aborted || cursor !== undefined)
  )
    await ctx.storage.set("delegation/cleanup-cursor", cleanupCursor(last, trees));
}
