import type { Plugin } from "@opencode/plugin";
import type { SessionContext } from "@opencode/plugin/promise/session";
import { Effect } from "effect";
import { isContextSessionNotFound } from "../delegation/native-errors";
import { diagnosticReason } from "../runtime/problems";
import { readSideChats } from "./record";

const notice = `<side-chat-notice>
This conversation is a Side chat.
The user opened it beside the original conversation, in a side panel, to talk without interrupting it while the original keeps working. Answer the user's messages here. The original still owns its task: don't continue it, redo it, or change what it is working on unless the user asks you to in this chat.
</side-chat-notice>`;

export function registerSideChatContext(
  ctx: Plugin.Context,
  ownersOf: (forkID: string) => AsyncIterable<string>,
) {
  const read = (sessionID: string) =>
    ctx.session.get({ sessionID }).catch((error: unknown) => {
      if (!isContextSessionNotFound(error)) throw error;
      return undefined;
    });

  async function isOpen(forkID: string) {
    // Legacy tab references are for lifecycle cleanup; selecting a tab doesn't register it.
    for await (const ownerID of ownersOf(forkID))
      if (readSideChats(await read(ownerID)).includes(forkID)) return true;
    return false;
  }

  async function insert({ sessionID, messages }: SessionContext) {
    const session = await read(sessionID);
    if (!session?.fork || session.time.archived !== undefined) return;
    // A request assembled before side-chat.open commits can proceed without the notice.
    // Every later assembly checks the authoritative annotation again.
    if (!(await isOpen(sessionID))) return;

    const forkNoticeID = `msg_fork_notice_${sessionID}`;
    const forkNotice = messages.findIndex((message) => message.id === forkNoticeID);
    let index = forkNotice + 1;
    if (forkNotice === -1) {
      // Cancellation or compaction can omit the native anchor. Copies keep their original
      // timestamps; join native context rows by ID to find the first visible local message.
      const history = await ctx.session.context({ sessionID });
      const local = new Set(
        history.filter((row) => row.time.created >= session.time.created).map((row) => row.id),
      );
      const firstLocal = messages.findIndex((message) => message.id && local.has(message.id));
      index = firstLocal === -1 ? messages.length : firstLocal;
    }
    messages.splice(index, 0, { role: "user", content: [{ type: "text", text: notice }] });
  }

  // OpenCode uses separate title/generate/compaction hooks. In particular, injecting into
  // compaction could turn a transient instruction into a saved, inheritable summary.
  return ctx.session.hook("context", async (event) => {
    try {
      await insert(event);
    } catch (error) {
      Effect.runSync(
        Effect.logWarning({ code: "side_chat.context_failed", reason: diagnosticReason(error) }),
      );
    }
  });
}
