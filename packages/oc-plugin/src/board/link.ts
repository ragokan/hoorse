// `board.link`: Start session links the issue into the new session's Work record, through the Work card's
// one writer. The link has no agent and no message, so the card shows it as "Linked" without "Show in chat".
import { isSessionNotFound } from "../delegation/native-errors";
import { OwnServiceError } from "../runtime/own-service";
import { clipTitle } from "../work/graphql";
import { WorkError } from "../work/ops";
import type { WorkOp, WorkRecord } from "../work/shared";
import { BoardPolicyError } from "./errors";
import type { BoardLink } from "./shared";

export type WriteWork = (
  sessionID: string,
  ops: WorkOp[],
  signal?: AbortSignal,
) => Promise<WorkRecord>;

export async function linkItem(
  write: WriteWork,
  input: BoardLink,
  signal?: AbortSignal,
): Promise<void> {
  const title = clipTitle(input.title) ?? input.title;
  try {
    await write(
      input.sessionID,
      [{ op: "work.link", link: { ref: input.ref, kind: input.kind, title } }],
      signal,
    );
  } catch (error) {
    if (isSessionNotFound(error))
      throw new BoardPolicyError("session_not_found", "Session not found");
    if (error instanceof WorkError) throw new BoardPolicyError(error.code, error.message);
    if (error instanceof OwnServiceError) throw new BoardPolicyError(error.code);
    throw error;
  }
}
