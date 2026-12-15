import "../../arktype.config.ts";
import { type } from "arktype";

const Entry = type("object").narrow((o) => !Array.isArray(o));

/** The latest human message a side has seen. */
export const UserMark = Entry.and({ id: "string", at: "number" }).pipe((m) => ({
  id: m.id,
  at: m.at,
}));

/** A pair's delivery state; a malformed user mark reads as none. */
export const StoredPair = Entry.and({
  count: "number",
  users: "unknown[]",
  slot: "number",
  rotated: "boolean",
});

/** One send in the sender's rate window. */
export const SendRow = Entry.and({ id: "string", at: "number" });
