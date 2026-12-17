import "../../arktype.config.ts";
import { type } from "arktype";

const Entry = type("object").narrow((o) => !Array.isArray(o));

/** Metadata the plugin wrote for a session; its owner is compared with the session. */
export const AnnotationOwner = Entry.and({ v: "1", sessionID: "string" });

/** The owner's annotation fields. */
export const StoredAnnotation = type({
  "+": "ignore",
  rev: "0 <= number.integer <= 9007199254740991",
  "sideChats?": type("string > 0")
    .array()
    .narrow((ids) => new Set(ids).size === ids.length),
  "unread?": Entry.and({ at: "number" }),
}).pipe((a) => ({
  rev: a.rev,
  ...(a.sideChats === undefined ? {} : { sideChats: [...a.sideChats] }),
  ...(a.unread === undefined ? {} : { unread: { at: a.unread.at } }),
}));

const Operation = Entry.and({ op: "'side-chat.open' | 'side-chat.close'", sessionID: "string" })
  .pipe((o) => ({ op: o.op, sessionID: o.sessionID }))
  .or(
    Entry.and({ op: "'unread.set'", unread: "boolean" }).pipe((o) => ({
      op: o.op,
      unread: o.unread,
    })),
  )
  .or(
    // The one work op admitted over RPC: dismissing a needs_user item from the app or TUI.
    // `answered`: the user's answer was sent as a message of its own, so the session needs no note.
    Entry.and({ op: "'needs.resolve'", id: "string > 0", "answered?": "boolean" }).pipe((o) => ({
      op: o.op,
      id: o.id,
      ...(o.answered ? { answered: true as const } : {}),
    })),
  );

/** `annotations.apply`; expectedRev is compared with the stored revision. */
export const ApplyRequest = Entry.and({
  sessionID: "string",
  ops: Operation.array(),
  "expectedRev?": "unknown",
}).pipe((r) => ({ sessionID: r.sessionID, ops: r.ops, expectedRev: r.expectedRev }));
