// The Board's GitHub writes (docs/board.md § Writes, PLAN §1.11): each action's gate, its request and what a refusal says.
// A gate that says no is a reason the control shows disabled: no request is tried.
import type { BoardItemDetail, BoardItemProject } from "@hoorse/protocol/board";
import type { HostStore } from "../../../core";
import { BOARD_OUTDATED, boardApi, boardFailure } from "../api";
import { refreshBoard } from "../store";

export type WriteResult = { ok: true } | { ok: false; reason: string };

/** What the user reads for a refused or failed write: the plan's wording per code, else the plugin's own message. */
function reasonOf(error: unknown, byCode: Readonly<Record<string, string>>): string {
  const failure = boardFailure(error);
  if (failure.kind === "outdated") return BOARD_OUTDATED;
  if (failure.kind === "refused") return byCode[failure.code] ?? failure.message;
  return failure.message;
}

/** Runs a write; once it lands, the Board reads again (the nav row's count, the shown project and the open item) so it shows at once. */
async function attempt(host: HostStore, request: () => Promise<unknown>, byCode: Readonly<Record<string, string>>): Promise<WriteResult> {
  try {
    await request();
    void refreshBoard(host);
    return { ok: true };
  } catch (error) {
    return { ok: false, reason: reasonOf(error, byCode) };
  }
}

// ---- Status ----

/** Why the Status can't be written, or null. */
export function statusBlock(project: Pick<BoardItemProject, "canWrite" | "statusField" | "title">): string | null {
  if (!project.canWrite) return `You can't edit ${project.title}`;
  if (!project.statusField) return `${project.title} has no Status field`;
  return null;
}

/** Sets the item's project Status to `optionId`. */
export function setProjectStatus(host: HostStore, project: BoardItemProject, optionId: string): Promise<WriteResult> {
  const fieldId = project.statusField;
  if (!fieldId) return Promise.resolve({ ok: false, reason: `${project.title} has no Status field` });
  return attempt(host, () => boardApi(host).setStatus({ projectId: project.projectId, itemId: project.itemId, fieldId, optionId }), {
    scope: `Needs the project scope on ${host.name()}: gh auth refresh -s project`,
    forbidden: `You can't edit ${project.title}`,
  });
}

// ---- Assign to me ----

/** Why "Assign to me" can't be tried, or null: no edit access, or already assigned to `login`. */
export function assignBlock(detail: Pick<BoardItemDetail, "canUpdate" | "assignees" | "repo">, login: string | null): string | null {
  if (!detail.canUpdate) return `You can't assign in ${detail.repo}`;
  if (login && detail.assignees.some((name) => name.toLowerCase() === login.toLowerCase())) return "Already assigned to you";
  return null;
}

export function assignToMe(host: HostStore, item: Pick<BoardItemDetail, "ref" | "repo">): Promise<WriteResult> {
  return attempt(host, () => boardApi(host).assign({ ref: item.ref }), { forbidden: `You can't assign in ${item.repo}` });
}

// ---- Watch on GitHub ----

/** Why GitHub's subscription can't be changed, or null. */
export function watchBlock(detail: Pick<BoardItemDetail, "canSubscribe" | "repo">): string | null {
  return detail.canSubscribe ? null : `You can't watch in ${detail.repo}`;
}

export function setWatching(host: HostStore, ref: string, on: boolean): Promise<WriteResult> {
  return attempt(host, () => boardApi(host).subscribe({ ref, on }), {});
}
