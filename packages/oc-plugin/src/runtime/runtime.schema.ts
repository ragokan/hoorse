import "../../arktype.config.ts";
import { type } from "arktype";

const Entry = type("object").narrow((o) => !Array.isArray(o));

/** OpenCode's shared service registration (`service.json`). */
export const ServiceRegistration = Entry.and({
  url: "string",
  pid: "number.integer",
  "password?": "string",
});

/** The service's own info: its process. */
export const ServerInfo = Entry.and({ pid: "number.integer" });

/** One native event; fields beyond type and data pass through. */
export const NativeEventEnvelope = Entry.and({
  "+": "ignore",
  type: "string",
  data: Entry.as<Record<string, unknown>>(),
});
/** A native error reply: a declared refusal names its `_tag`; the message may sit under data. */
export const NativeErrorBody = Entry.and({
  "+": "ignore",
  "_tag?": "unknown",
  "message?": "unknown",
  "data?": "unknown",
});

/** The data of a native error reply. */
export const NativeErrorData = Entry.and({ "+": "ignore", "message?": "unknown" });

/** OpenCode's plugin status list. */
export const PluginStatuses = type({ "+": "ignore", data: "unknown[]" });

/** A plugin status with its declared ID. */
export const DeclaredPlugin = type({ "+": "ignore", id: "string" });

/** A local plugin that failed to import: import failures declare no ID. */
export const FailedImport = type({
  "+": "ignore",
  "id?": "undefined",
  state: { "+": "ignore", status: "'failed'" },
  source: { "+": "ignore", type: "'local'", path: "string" },
});
