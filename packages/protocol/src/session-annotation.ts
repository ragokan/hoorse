import "@hoorse/protocol/arktype.config";
import { type } from "arktype";

/** The Side chats in the plugin's own record, `metadata["opencode-improved"]`. */
export const SideChatAnnotation = type({
  v: "1",
  sessionID: "string",
  rev: "number.integer >= 0 & number.safe",
  "sideChats?": "(string > 0)[]",
});
