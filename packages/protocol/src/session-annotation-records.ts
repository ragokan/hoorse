import "@hoorse/protocol/arktype.config";
import { type } from "arktype";

// The plugin's own record in `metadata["opencode-improved"]` (opencode-improved
// `src/annotations/record.ts`). Each reader checks only the fields it reads, so a malformed field
// hides only itself. A module of their own, so a test can count each validation.
const Owner = type({ v: "1", sessionID: "string", rev: "number.integer >= 0 & number.safe" });
export const UnreadAnnotation = Owner.merge({
  "unread?": { at: "number" },
});
export const SideChatAnnotation = Owner.merge({
  "sideChats?": "(string > 0)[]",
});
