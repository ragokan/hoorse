import "../../arktype.config.ts";
import { type } from "arktype";
import path from "node:path";

const Entry = type("object").narrow((o) => !Array.isArray(o));
const Name = type("string > 0");

/** A display name: any text with a visible character. */
const Label = type("string").narrow((s) => /\S/.test(s));

/** Saved MCP display names for one config file. */
export const StoredPresentation = Entry.and({ labels: Entry.and({ "[string]": Label }) });

/** `config.write`: the revision the edit applies to, and the edit. */
export const WriteRequest = Entry.and({
  "+": "ignore",
  expectedRevision: "string",
  edit: Entry.and({ op: "'mcp.set'", name: Name, disabled: "boolean" }).or(
    Entry.and({ op: "'mcp.remove'", name: Name }),
  ),
});

/** `config.read`: an optional absolute folder. */
export const ReadRequest = Entry.and({
  "+": "ignore",
  "directory?": type("string").narrow((s) => path.isAbsolute(s)),
});
