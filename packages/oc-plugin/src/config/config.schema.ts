import "../../arktype.config.ts";
import { type } from "arktype";
import path from "node:path";

const Entry = type("object").narrow((o) => !Array.isArray(o));
/** A Settings edit names each key it sets: a key holding undefined is not a value. */
const defined = (o: object) => Object.values(o).every((value) => value !== undefined);

/** A parsed config document's root. */
export const ConfigDocument = Entry;

/** An Agent or MCP server name. */
export const Name = type("string > 0");

/** A display name: any text with a visible character. */
export const Label = type("string").narrow((s) => /\S/.test(s));

/** `{ keep: true }`: keep the saved secret or URL. */
export const KeepSaved = Entry.and({ "+": "reject", keep: "true" });
/** `{ value }`: save this secret. */
export const SecretValue = Entry.and({ "+": "reject", value: "string" });
/** `{ remove: true }`: remove the saved secret. */
export const SecretRemove = Entry.and({ "+": "reject", remove: "true" });

const SELECTION = /^[^/#]+\/[^#]+(?:#[^#]+)?$/;

const SelectionText = type("string").narrow((s) => SELECTION.test(s));
const SelectionObject = Entry.and({
  "+": "reject",
  providerID: "string",
  model: "string",
  "variant?": "string",
});
const selectionText = (s: typeof SelectionObject.infer) =>
  `${s.providerID}/${s.model}${s.variant === undefined ? "" : `#${s.variant}`}`;

/** An Agent's model: `provider/model#variant`, or the same as an object. Written as given. */
const ModelSelection = SelectionText.or(
  SelectionObject.narrow((s) => SELECTION.test(selectionText(s))),
);

/** A model selection as its text. */
export const Selection = ModelSelection.pipe((s) => (typeof s === "string" ? s : selectionText(s)));

const Permission = Entry.and({
  "+": "reject",
  action: "string",
  resource: "string",
  effect: "'allow' | 'deny' | 'ask'",
});

/** An Agent as Settings edits it; request header values are secrets, checked one by one. */
export const AgentEdit = Entry.and({
  "+": "reject",
  "model?": ModelSelection,
  "system?": "string",
  "description?": "string",
  "mode?": "'subagent' | 'primary' | 'all'",
  "hidden?": "boolean",
  "color?": /^#[0-9a-f]{6}$/i,
  "steps?": "number.integer >= 1",
  "disabled?": "boolean",
  "permissions?": Permission.array(),
  "requestHeaders?": Entry,
}).narrow(defined);

const Timeout = Entry.and({
  "+": "reject",
  "startup?": "number.integer >= 1",
  "catalog?": "number.integer >= 1",
  "execution?": "number.integer >= 1",
}).narrow(defined);

const HttpUrl = type("string").narrow((s) => {
  try {
    return ["http:", "https:"].includes(new URL(s).protocol);
  } catch {
    return false;
  }
});

/** An MCP server as Settings edits it; environment and header values are secrets. */
export const Server = Entry.and({
  "+": "reject",
  type: "'local'",
  command: "string[]",
  "cwd?": "string",
  "environment?": "unknown",
  "disabled?": "boolean",
  "timeout?": Timeout,
}).or(
  Entry.and({
    "+": "reject",
    type: "'remote'",
    url: KeepSaved.or(HttpUrl),
    "headers?": "unknown",
    "oauth?": "boolean",
    "disabled?": "boolean",
    "timeout?": Timeout,
  }),
);

/** A markdown Agent's `request`: its settings, headers and body are objects, header values text. */
export const MarkdownRequest = Entry.and({
  "+": "ignore",
  "settings?": Entry,
  "headers?": Entry.and({ "[string]": "string" }),
  "body?": Entry,
});

/** Saved MCP display names for one config file. */
export const StoredPresentation = Entry.and({
  revision: "string > 0",
  labels: Entry.and({ "[string]": Label }),
}).pipe((p) => ({ revision: p.revision, labels: { ...p.labels } }));

/** `config.write`: the revision the edits apply to, and the edits. */
export const WriteRequest = Entry.and({
  "+": "ignore",
  expectedRevision: "string",
  edits: Entry.array(),
});

/** `config.read`: an optional absolute folder. */
export const ReadRequest = Entry.and({
  "+": "ignore",
  "directory?": type("string").narrow((s) => path.isAbsolute(s)),
});
