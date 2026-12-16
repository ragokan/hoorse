import type { OwnServiceClient } from "../runtime/own-service.js";
import { isNativeError, isSessionNotFound } from "./native-errors.js";

export async function noticeExists(
  client: OwnServiceClient,
  sessionID: string,
  noticeID: string,
  signal?: AbortSignal,
) {
  if (
    (await client.session.inbox.list({ sessionID }, { signal })).some(
      (item) => item.id === noticeID,
    )
  )
    return true;
  try {
    const message = await client.session.message.get(
      { sessionID, messageID: noticeID },
      { signal },
    );
    return message.type === "synthetic";
  } catch (error) {
    if (isNativeError(error, "MessageNotFoundError")) return false;
    throw error;
  }
}

export async function deleteInboxRow(
  client: OwnServiceClient,
  sessionID: string,
  noticeID: string,
  signal?: AbortSignal,
) {
  await client
    .request(
      "DELETE",
      `/api/session/${encodeURIComponent(sessionID)}/inbox/${encodeURIComponent(noticeID)}`,
      { signal },
    )
    .catch((error: unknown) => {
      if (isNativeError(error, "InboxConflictError")) return;
      throw error;
    });
}

export async function inboxIDs(client: OwnServiceClient, sessionID: string, signal?: AbortSignal) {
  const inbox = await client.session.inbox
    .list({ sessionID }, { signal })
    .catch((error: unknown) => {
      if (isSessionNotFound(error)) return [];
      throw error;
    });
  return new Set(inbox.map((item) => item.id));
}
