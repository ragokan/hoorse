// Trustme's generative UI contract: the spec format, the catalog, JSON-patch replay, checklist tick
// helpers and the sealed widget frame. Shared by the Trustme OpenCode plugin (tools), the Trustme
// daemon (tick storage and /genui/frame) and the Trustme build of the app (renderer). Nothing here
// is loaded by Hoorse or Hoorse Beta.
import { GENUI_CATALOG } from "./genui-catalog.js";

export { GENUI_CATALOG };
export type GenuiCatalog = typeof GENUI_CATALOG;

/** The four tools the model sees (OpenCode tool names, bare). */
export const GENUI_TOOL_NAMES = ["render_spec", "show_widget", "edit_widget", "read_me"] as const;
export type GenuiToolName = (typeof GENUI_TOOL_NAMES)[number];
/** The tools that draw UI; read_me returns guidance only. */
export const GENUI_UI_TOOLS = ["render_spec", "show_widget", "edit_widget"] as const;
export type GenuiUiToolName = (typeof GENUI_UI_TOOLS)[number];

/** The GenUI tool a stored tool name is (older Trustme chats carry the mcp prefix), or undefined. */
export function genuiToolName(stored: string): GenuiToolName | undefined {
  const bare = stored.startsWith("mcp__trustme__") ? stored.slice("mcp__trustme__".length) : stored;
  return GENUI_TOOL_NAMES.find((name) => name === bare);
}

// ---- spec ---------------------------------------------------------------

export interface GenuiElement {
  type: string;
  props?: Record<string, unknown>;
  children?: string[];
}
export interface GenuiSpec {
  root: string;
  elements: Record<string, GenuiElement>;
  state?: Record<string, unknown>;
}
export interface JsonPatchOp {
  op: "add" | "replace" | "remove";
  path: string;
  value?: unknown;
}
export interface WidgetEdit {
  old: string;
  new: string;
}
/** A stored generative UI call: its tool name, its part/call id and its input. */
export interface StoredGenuiCall {
  readonly name: string;
  readonly toolUseId: string;
  readonly input: unknown;
  readonly messageId?: string;
  readonly failed?: boolean | null;
}

/** Limits from INTERFACES §6: UI JSON is at most 64 KB. */
export const GENUI_MAX_JSON_BYTES = 64 * 1024;
export const GENUI_MAX_TITLE_LENGTH = 120;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const cloneJson = <T>(value: T): T => {
  if (value === undefined) return value;
  const copy: T = JSON.parse(JSON.stringify(value));
  return copy;
};

// ---- JSON pointer and patches -------------------------------------------

export const escapePointerToken = (token: string) =>
  token.replaceAll("~", "~0").replaceAll("/", "~1");
export const unescapePointerToken = (token: string) =>
  token.replaceAll("~1", "/").replaceAll("~0", "~");
const escapeToken = escapePointerToken;
const unescapeToken = unescapePointerToken;

export function pointerOf(path: string): string[] {
  if (!path || path === "/") return [];
  return path.replace(/^\//, "").split("/").map(unescapeToken);
}

export function getByPointer(root: unknown, path: string): unknown {
  let cur: unknown = root;
  for (const part of pointerOf(path)) {
    if (cur === null || typeof cur !== "object") return undefined;
    if (Array.isArray(cur)) {
      if (!/^(0|[1-9]\d*)$/.test(part)) return undefined;
      cur = cur[Number(part)];
    } else cur = Reflect.get(cur, part);
  }
  return cur;
}

function childAt(node: unknown, key: string): unknown {
  if (Array.isArray(node)) return node[key === "-" ? node.length : Number(key)];
  return isRecord(node) ? node[key] : undefined;
}

export function setByPointer(root: unknown, path: string, value: unknown): unknown {
  const parts = pointerOf(path);
  if (parts.length === 0) return value;
  const write = (node: unknown, index: number): unknown => {
    const key = parts[index];
    if (index === parts.length - 1) {
      if (Array.isArray(node)) {
        const copy = [...node];
        if (key === "-") copy.push(value);
        else copy[Number(key)] = value;
        return copy;
      }
      return { ...(isRecord(node) ? node : {}), [key]: value };
    }
    const next = write(childAt(node, key), index + 1);
    if (Array.isArray(node)) {
      const copy = [...node];
      copy[key === "-" ? copy.length : Number(key)] = next;
      return copy;
    }
    return { ...(isRecord(node) ? node : {}), [key]: next };
  };
  return write(root, 0);
}

export function removeByPointer(root: unknown, path: string): unknown {
  const parts = pointerOf(path);
  if (parts.length === 0) return undefined;
  const remove = (node: unknown, index: number): unknown => {
    const key = parts[index];
    if (index === parts.length - 1) {
      if (Array.isArray(node)) {
        const at = Number(key);
        if (!Number.isInteger(at) || at < 0 || at >= node.length) return node;
        return [...node.slice(0, at), ...node.slice(at + 1)];
      }
      if (!isRecord(node)) return node;
      if (!Object.hasOwn(node, key)) return node;
      const copy = { ...node };
      delete copy[key];
      return copy;
    }
    const child = Array.isArray(node) ? node[Number(key)] : childAt(node, key);
    if (child === undefined) return node;
    const next = remove(child, index + 1);
    if (Array.isArray(node)) {
      const copy = [...node];
      copy[Number(key)] = next;
      return copy;
    }
    return { ...(isRecord(node) ? node : {}), [key]: next };
  };
  return remove(root, 0);
}

/** Applies RFC 6902 add/replace/remove operations onto a spec (immutable). */
export function applySpecPatches(base: GenuiSpec, patches: readonly JsonPatchOp[]): GenuiSpec {
  let current: unknown = cloneJson({
    root: base.root,
    elements: { ...base.elements },
    ...(base.state ? { state: { ...base.state } } : {}),
  });
  for (const patch of patches) {
    if (!isRecord(patch) || typeof patch.path !== "string") continue;
    if (patch.op === "remove") current = removeByPointer(current, patch.path);
    else if (patch.op === "add" || patch.op === "replace")
      current = setByPointer(current, patch.path, cloneJson(patch.value));
  }
  return normalizeSpec(current, base);
}

// Only the type is checked here: validateSpec reports malformed props and children.
function isGenuiElement(value: unknown): value is GenuiElement {
  return isRecord(value) && typeof value.type === "string";
}

function normalizeSpec(value: unknown, fallback?: GenuiSpec): GenuiSpec {
  if (isRecord(value) && isRecord(value.elements)) {
    const elements: Record<string, GenuiElement> = {};
    for (const [id, element] of Object.entries(value.elements))
      if (isGenuiElement(element)) elements[id] = element;
    const spec: GenuiSpec = {
      root: typeof value.root === "string" ? value.root : (fallback?.root ?? ""),
      elements,
    };
    if (isRecord(value.state)) spec.state = value.state;
    return spec;
  }
  return fallback ?? { root: "", elements: {} };
}

/**
 * A stored call's argument, parsed when the model sent an object or array as a JSON string. OpenCode
 * parses such an argument before the tool runs, but the stored call keeps the model's raw input.
 */
function storedArgument(value: unknown): unknown {
  if (typeof value !== "string") return value;
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
}

/** The spec a render_spec call's input holds, or applies onto base when it carries patches. */
export function applySpecCall(input: unknown, base: GenuiSpec | undefined): GenuiSpec | undefined {
  if (!isRecord(input)) return base;
  const spec = storedArgument(input.spec);
  if (isRecord(spec)) return normalizeSpec(spec);
  const patches = storedArgument(input.patches);
  if (Array.isArray(patches)) {
    // applySpecPatches skips an operation that is not an object with a path.
    const operations: JsonPatchOp[] = patches;
    return applySpecPatches(base ?? { root: "", elements: {} }, operations);
  }
  return base;
}

const titleOfCall = (call: StoredGenuiCall): string => {
  if (!isRecord(call.input) || typeof call.input.title !== "string") return "";
  return call.input.title;
};

/**
 * The spec a title shows before the call `beforeId` (or after every call when undefined), and how
 * many render_spec calls built it. Failed calls are included, as old Trustme replayed them.
 */
export function specBefore(
  calls: readonly StoredGenuiCall[],
  title: string,
  beforeId?: string,
): { spec: GenuiSpec | undefined; version: number } {
  let spec: GenuiSpec | undefined;
  let version = 0;
  for (const call of calls) {
    if (call.toolUseId === beforeId) break;
    if (genuiToolName(call.name) !== "render_spec" || titleOfCall(call) !== title) continue;
    spec = applySpecCall(call.input, spec);
    version += 1;
  }
  return { spec, version };
}

/** The spec the render_spec call `toolUseId` draws. */
export function specOfCall(
  calls: readonly StoredGenuiCall[],
  toolUseId: string,
): GenuiSpec | undefined {
  const call = calls.find((candidate) => candidate.toolUseId === toolUseId);
  if (!call || genuiToolName(call.name) !== "render_spec") return undefined;
  const title = titleOfCall(call);
  return applySpecCall(call.input, specBefore(calls, title, toolUseId).spec);
}

// ---- widgets ------------------------------------------------------------

/** Applies edit_widget edits in order; every old text must be present and non-empty. */
export function applyWidgetEdits(
  code: string,
  edits: readonly WidgetEdit[],
): { ok: true; code: string } | { ok: false; error: string } {
  if (!Array.isArray(edits) || edits.length === 0)
    return { ok: false, error: "edits must not be empty" };
  let current = code;
  for (const [index, edit] of edits.entries()) {
    if (!isRecord(edit) || typeof edit.old !== "string" || typeof edit.new !== "string")
      return { ok: false, error: `edit ${index + 1}: old and new must be strings` };
    if (edit.old === "") return { ok: false, error: `edit ${index + 1}: old must not be empty` };
    const at = current.indexOf(edit.old);
    if (at < 0) return { ok: false, error: `edit ${index + 1}: old text was not found` };
    current = current.slice(0, at) + edit.new + current.slice(at + edit.old.length);
  }
  return { ok: true, code: current };
}

/** A title's latest widget code before `beforeId`, and how many calls built it. */
export function widgetBefore(
  calls: readonly StoredGenuiCall[],
  title: string,
  beforeId?: string,
): { code: string; version: number } | undefined {
  let code: string | undefined;
  let version = 0;
  for (const call of calls) {
    if (call.toolUseId === beforeId) break;
    if (titleOfCall(call) !== title) continue;
    const args = isRecord(call.input) ? call.input : {};
    const edits = storedArgument(args.edits);
    const kind = genuiToolName(call.name);
    if (kind === "show_widget" && typeof args.html === "string") {
      code = args.html;
      version += 1;
    } else if (
      kind === "edit_widget" &&
      code !== undefined &&
      Array.isArray(edits) &&
      call.failed !== true
    ) {
      // applyWidgetEdits rejects an edit whose old and new are not strings.
      const list: WidgetEdit[] = edits;
      const applied = applyWidgetEdits(code, list);
      if (applied.ok) {
        code = applied.code;
        version += 1;
      }
    }
  }
  return code === undefined ? undefined : { code, version };
}

/** A widget's code right after the call `toolUseId` (a show or an edit that applies), or undefined. */
export function widgetAfter(
  calls: readonly StoredGenuiCall[],
  toolUseId: string,
): string | undefined {
  const at = calls.findIndex((call) => call.toolUseId === toolUseId);
  const call = calls[at];
  if (!call) return undefined;
  const kind = genuiToolName(call.name);
  if (kind !== "show_widget" && kind !== "edit_widget") return undefined;
  const title = titleOfCall(call);
  const before = widgetBefore(calls, title, toolUseId)?.version ?? 0;
  const after = widgetBefore(calls.slice(0, at + 1), title);
  return after && after.version > before ? after.code : undefined;
}

/** Whether a later show/edit of the same title in the same message replaces this widget call. */
export function widgetSuperseded(calls: readonly StoredGenuiCall[], toolUseId: string): boolean {
  const at = calls.findIndex((call) => call.toolUseId === toolUseId);
  const call = calls[at];
  if (!call) return false;
  const title = titleOfCall(call);
  if (title === "" || call.messageId === undefined) return false;
  const kind = genuiToolName(call.name);
  if (kind !== "show_widget" && kind !== "edit_widget") return false;
  for (let index = at + 1; index < calls.length; index++) {
    const later = calls[index];
    if (later.messageId !== call.messageId) continue;
    const laterKind = genuiToolName(later.name);
    if (
      titleOfCall(later) !== title ||
      (laterKind !== "show_widget" && laterKind !== "edit_widget")
    )
      continue;
    if (laterKind === "show_widget") {
      const html = isRecord(later.input) ? later.input.html : undefined;
      if (typeof html === "string" && html.trim() !== "") return true;
    } else if (
      later.failed !== true &&
      widgetAfter(calls.slice(0, index + 1), later.toolUseId) !== undefined
    ) {
      return true;
    }
  }
  return false;
}

// ---- checklists ---------------------------------------------------------

/** The state key a checklist that holds its own value is bound under. */
export const CHECK_OWN_PREFIX = "/__checks";

export function checklistBinding(value: unknown): string | undefined {
  if (isRecord(value) && typeof value.$bindState === "string" && value.$bindState)
    return value.$bindState;
  return undefined;
}

const IDENTITY_FIELDS = ["id", "key", "label", "text"] as const;
function identityOf(item: unknown): string | undefined {
  if (!isRecord(item)) return undefined;
  for (const field of IDENTITY_FIELDS) {
    const value = item[field];
    if ((typeof value === "string" && value) || typeof value === "number")
      return `${field}=${value}`;
  }
  return undefined;
}
function itemToken(items: readonly unknown[], index: number): string {
  const identity = identityOf(items[index]);
  if (identity === undefined || identity.length > 100) return String(index);
  const shared = items.some((item, other) => other !== index && identityOf(item) === identity);
  return shared ? String(index) : "~" + escapeToken(identity);
}

/**
 * A checklist's shared key: its state path (JSON Pointer), with each list index named by the
 * item's identity so ticks follow items across reorder/insert/remove, plus an option value for a
 * CheckboxGroup item. The renderer computes it; it is opaque to the daemon, which stores it as given.
 */
export function checklistKey(path: string, state: unknown, item?: string): string {
  let node: unknown = state;
  let key = "";
  for (const token of path.split("/").slice(1)) {
    if (Array.isArray(node) && /^(0|[1-9]\d*)$/.test(token)) {
      key += "/" + itemToken(node, Number(token));
      node = node[Number(token)];
    } else {
      key += "/" + token;
      node = isRecord(node) ? node[unescapeToken(token)] : undefined;
    }
  }
  return item === undefined ? key : `${key}#${escapeToken(item)}`;
}

/** Stored per message: `metadata.trustme.ticks[partId][key]`. */
export type TrustmeTicks = Readonly<Record<string, Readonly<Record<string, boolean>>>>;

/** The tick request payload (without the wire envelope's type/requestId). */
export interface GenuiTickInput {
  sessionId: string;
  partId: string;
  key: string;
  checked: boolean;
}

/** The tick broadcast's payload. */
export interface GenuiTickedPayload {
  sessionId: string;
  partId: string;
  key: string;
  checked: boolean;
}

const TRUSTME_ANNOTATION = "trustme";

export function trustmeTicks(
  metadata: Readonly<Record<string, unknown>> | undefined,
): TrustmeTicks {
  const annotation = metadata?.[TRUSTME_ANNOTATION];
  if (!isRecord(annotation) || !isRecord(annotation.ticks)) return {};
  const out: Record<string, Record<string, boolean>> = {};
  for (const [partId, values] of Object.entries(annotation.ticks)) {
    if (!isRecord(values)) continue;
    const checked: Record<string, boolean> = {};
    for (const [key, value] of Object.entries(values))
      if (typeof value === "boolean") checked[key] = value;
    out[partId] = checked;
  }
  return out;
}

export function tickInMetadata(
  metadata: Readonly<Record<string, unknown>> | undefined,
  partId: string,
  key: string,
): boolean | undefined {
  return trustmeTicks(metadata)[partId]?.[key];
}

/** The message metadata with one tick set, keeping every other key (author, other ticks). */
export function withGenuiTick(
  metadata: Readonly<Record<string, unknown>> | undefined,
  partId: string,
  key: string,
  checked: boolean,
): Record<string, unknown> {
  const next: Record<string, unknown> = isRecord(metadata) ? cloneJson(metadata) : {};
  const annotation: Record<string, unknown> = isRecord(next[TRUSTME_ANNOTATION])
    ? { ...next[TRUSTME_ANNOTATION] }
    : {};
  const ticks: Record<string, unknown> = isRecord(annotation.ticks) ? { ...annotation.ticks } : {};
  const part: Record<string, unknown> = isRecord(ticks[partId]) ? { ...ticks[partId] } : {};
  part[key] = checked;
  ticks[partId] = part;
  annotation.ticks = ticks;
  next[TRUSTME_ANNOTATION] = annotation;
  return next;
}

// ---- catalog validation -------------------------------------------------

type PropSchema = Record<string, unknown>;
const CATALOG_COMPONENTS: Record<
  string,
  { description?: string; props?: PropSchema; slots?: readonly string[] }
> = GENUI_CATALOG.components;
export const GENUI_COMPONENT_TYPES = Object.keys(CATALOG_COMPONENTS);

function matchesType(value: unknown, typeName: string): boolean {
  switch (typeName) {
    case "string":
      return typeof value === "string";
    case "number":
      return typeof value === "number" && Number.isFinite(value);
    case "integer":
      return typeof value === "number" && Number.isInteger(value);
    case "boolean":
      return typeof value === "boolean";
    case "array":
      return Array.isArray(value);
    case "object":
      return isRecord(value);
    case "null":
      return value === null;
    default:
      return true;
  }
}

const isBinding = (value: unknown): boolean =>
  isRecord(value) && (typeof value.$bindState === "string" || typeof value.$bindItem === "string");

function validateAlternatives(
  schema: PropSchema,
  value: unknown,
  path: string,
  issues: string[],
  depth: number,
): boolean {
  if (!Array.isArray(schema.anyOf)) return false;
  const alternatives: PropSchema[] = schema.anyOf;
  const ok = alternatives.some((alt) => {
    const scratch: string[] = [];
    validateAgainst(alt, value, path, scratch, depth + 1);
    return scratch.length === 0 && matchesTypeForSchema(alt, value);
  });
  if (!ok) issues.push(`${path}: invalid value`);
  return true;
}

function schemaTypes(type: unknown): string[] {
  if (Array.isArray(type)) return type;
  return typeof type === "string" ? [type] : [];
}

/** Checks type, enum and const; true when the value is invalid (an issue was added). */
function validateScalar(
  schema: PropSchema,
  value: unknown,
  path: string,
  issues: string[],
): boolean {
  if (schema.type !== undefined) {
    const types = schemaTypes(schema.type);
    if (!types.some((t) => matchesType(value, t))) {
      issues.push(`${path}: expected ${types.join(" or ")}`);
      return true;
    }
  }
  if (Array.isArray(schema.enum) && !schema.enum.includes(value)) {
    issues.push(`${path}: expected one of ${schema.enum.join(", ")}`);
    return true;
  }
  if (Object.hasOwn(schema, "const") && schema.const !== value) {
    issues.push(`${path}: expected ${String(schema.const)}`);
    return true;
  }
  return false;
}

function validateObjectProps(
  schema: PropSchema,
  value: unknown,
  path: string,
  issues: string[],
  depth: number,
): void {
  if (!isRecord(schema.properties) || !isRecord(value)) return;
  const required: string[] = Array.isArray(schema.required) ? schema.required : [];
  for (const key of required)
    if (value[key] === undefined) issues.push(`${path}.${key}: missing required prop`);
  for (const [key, propSchema] of Object.entries(schema.properties)) {
    if (value[key] === undefined || !isRecord(propSchema)) continue;
    validateAgainst(propSchema, value[key], `${path}.${key}`, issues, depth + 1);
  }
}

function validateAgainst(
  schema: PropSchema,
  value: unknown,
  path: string,
  issues: string[],
  depth: number,
) {
  if (issues.length >= 25 || depth > 8) return;
  // A checklist/field binding is the model's shorthand for "this control writes state here";
  // the catalog's prop type is the bound value's type.
  if (isBinding(value)) return;
  if (validateAlternatives(schema, value, path, issues, depth)) return;
  if (validateScalar(schema, value, path, issues)) return;
  validateObjectProps(schema, value, path, issues, depth);
  const { items } = schema;
  if (schema.type === "array" && Array.isArray(value) && isRecord(items))
    value
      .slice(0, 50)
      .forEach((entry, index) =>
        validateAgainst(items, entry, `${path}[${index}]`, issues, depth + 1),
      );
}

function matchesTypeForSchema(schema: PropSchema, value: unknown): boolean {
  if (schema.type !== undefined) {
    return schemaTypes(schema.type).some((t) => matchesType(value, t));
  }
  return true;
}

/**
 * The problems of a spec against the catalog, as short messages the model can fix from. Empty when
 * the spec is valid. A spec's root and every child must name an element; every element's type must
 * be a catalog component, and its props must satisfy the catalog's schema for that component.
 */
function validateElement(
  id: string,
  raw: unknown,
  elements: Record<string, unknown>,
  issues: string[],
): void {
  if (!isRecord(raw)) {
    issues.push(`elements.${id}: must be an object`);
    return;
  }
  if (typeof raw.type !== "string" || raw.type === "") {
    issues.push(`elements.${id}: missing type`);
    return;
  }
  const component = CATALOG_COMPONENTS[raw.type];
  if (!component) {
    issues.push(`elements.${id}: unknown component "${raw.type}"`);
    return;
  }
  if (raw.props !== undefined && !isRecord(raw.props))
    issues.push(`elements.${id}.props: must be an object`);
  else if (isRecord(raw.props) && component.props)
    validateAgainst(component.props, raw.props, `elements.${id}.props`, issues, 0);
  if (raw.children === undefined) return;
  if (!Array.isArray(raw.children) || raw.children.some((child) => typeof child !== "string")) {
    issues.push(`elements.${id}.children: must be an array of element ids`);
    return;
  }
  const children: string[] = raw.children;
  for (const child of children)
    if (!Object.hasOwn(elements, child))
      issues.push(`elements.${id}.children: no element "${child}"`);
}

function checkSpecCycles(elements: Record<string, unknown>, root: unknown, issues: string[]): void {
  const seen = new Set<string>();
  const stack = new Set<string>();
  const visit = (id: string, depth: number) => {
    if (depth > 64) {
      issues.push(`elements.${id}: nesting is too deep`);
      return;
    }
    if (stack.has(id)) {
      issues.push(`elements.${id}: children form a cycle`);
      return;
    }
    if (seen.has(id)) return;
    seen.add(id);
    stack.add(id);
    const el = elements[id];
    const children = isRecord(el) && Array.isArray(el.children) ? (el.children as unknown[]) : [];
    for (const child of children)
      if (typeof child === "string" && Object.hasOwn(elements, child)) visit(child, depth + 1);
    stack.delete(id);
  };
  if (typeof root === "string" && Object.hasOwn(elements, root)) visit(root, 0);
}

export function validateGenuiSpec(spec: unknown): string[] {
  const issues: string[] = [];
  if (!isRecord(spec)) return ["spec must be an object with root and elements"];
  if (typeof spec.root !== "string" || spec.root === "") issues.push("root must be an element id");
  if (!isRecord(spec.elements)) return [...issues, "elements must be an object"];
  const elements = spec.elements;
  const count = Object.keys(elements).length;
  if (count === 0) issues.push("elements must not be empty");
  if (count > 500) issues.push("spec has too many elements (at most 500)");
  if (spec.state !== undefined && !isRecord(spec.state)) issues.push("state must be an object");
  if (typeof spec.root === "string" && spec.root !== "" && !Object.hasOwn(elements, spec.root))
    issues.push(`root: no element "${spec.root}"`);
  for (const [id, raw] of Object.entries(elements)) {
    if (issues.length >= 25) break;
    validateElement(id, raw, elements, issues);
  }
  checkSpecCycles(elements, spec.root, issues);
  return issues;
}

/** Whether a render_spec input's JSON is within the contract's size bound. */
export function genuiJsonBytes(value: unknown): number {
  return new TextEncoder().encode(JSON.stringify(value) ?? "").length;
}

// ---- widget frame -------------------------------------------------------

export const GENUI_FRAME_PATH = "/genui/frame";
/** The frame's hello to its parent, once its page has loaded. */
export const WIDGET_FRAME_HELLO = "trustme:widget-frame";
/** The parent's one message to the frame: `{ type, html }` (structured or JSON string). */
export const WIDGET_FRAME_HTML = "trustme:widget-html";

export const WIDGET_START_HEIGHT = 150;
export const WIDGET_MAX_HEIGHT = 720;
export const WIDGET_PROMPT_MAX_LENGTH = 4000;
export const WIDGET_PROMPT_INTERVAL_MS = 1000;
export const WIDGET_DRAFT_MAX_LENGTH = 16000;

/** The sealed policy of a widget frame: inline script and style only; data: images; no network. */
export const WIDGET_FRAME_POLICY = [
  "default-src 'none'",
  "script-src 'unsafe-inline'",
  "style-src 'unsafe-inline'",
  "img-src data: blob:",
  "font-src data:",
  "media-src data: blob:",
  "connect-src 'none'",
  "frame-src 'none'",
  "worker-src blob:",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'self'",
  "sandbox allow-scripts",
  "webrtc 'block'",
].join("; ");

export const WIDGET_FRAME_META_CSP =
  "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:; connect-src 'none'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'";

export interface WidgetMessage {
  type: "sendPrompt";
  text: string;
}
export type WidgetFrameMessage =
  | { type: "sendPrompt"; text: string }
  | { type: "openLink"; url: string }
  | { type: "resize"; height: number };

export function parseWidgetMessage(raw: unknown): WidgetFrameMessage | undefined {
  let value: unknown = raw;
  if (typeof raw === "string") {
    try {
      value = JSON.parse(raw);
    } catch {
      return undefined;
    }
  }
  if (!isRecord(value)) return undefined;
  if (value.type === "sendPrompt" && typeof value.text === "string")
    return { type: "sendPrompt", text: value.text };
  if (value.type === "openLink" && typeof value.url === "string")
    return { type: "openLink", url: value.url };
  if (value.type === "resize" && typeof value.height === "number" && Number.isFinite(value.height))
    return { type: "resize", height: value.height };
  return undefined;
}

export function widgetHeight(reported: number | undefined): number {
  if (reported === undefined) return WIDGET_START_HEIGHT;
  return Number.isFinite(reported) ? Math.min(Math.max(reported, 0), WIDGET_MAX_HEIGHT) : 0;
}

/**
 * A message of a widget frame loaded by URL (`/genui/frame#<tag>`, the web build): such a frame has no
 * `window.nsh` of the player's, so the page posts `{ tag, data }` to the player's page, and a card takes the
 * messages carrying its own tag.
 */
export function widgetFrameTagged(value: unknown, tag: string): string | undefined {
  if (!isRecord(value) || value.tag !== tag || typeof value.data !== "string") return undefined;
  return value.data;
}

/**
 * The frame shell page: says hello, takes the widget's HTML once, then gets out of its way. Loaded by URL with a
 * tag (`#<16..64 of A-Za-z0-9_->`) and no `window.nsh`, it makes one that posts tagged messages to its parent; a
 * window's properties outlive `document.open`, so the widget's own page posts through it too.
 */
export function widgetFramePage(): string {
  const hello = JSON.stringify({ type: WIDGET_FRAME_HELLO });
  const htmlType = JSON.stringify(WIDGET_FRAME_HTML);
  const script = [
    "(function(){",
    "var tag=/^#([A-Za-z0-9_-]{16,64})$/.exec(location.hash);if(!window.nsh&&tag&&window.parent&&window.parent!==window)",
    'window.nsh={postMessage:function(data){window.parent.postMessage({tag:tag[1],data:String(data)},"*");}};',
    'var sent=false;function post(message){var text=typeof message==="string"?message:JSON.stringify(message);',
    "if(window.nsh&&window.nsh.postMessage)window.nsh.postMessage(text);",
    'else if(window.parent&&window.parent!==window)window.parent.postMessage(message,"*");}',
    'function take(event){var data=event.data;if(typeof data==="string"){try{data=JSON.parse(data);}catch(e){return;}}',
    "if(!data||data.type!==" + htmlType + '||typeof data.html!=="string")return;',
    'window.removeEventListener("message",take);document.open();document.write(data.html);document.close();}',
    'window.addEventListener("message",take);post(' + JSON.stringify(hello) + ");",
    "})();",
  ].join("");
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="${WIDGET_FRAME_META_CSP}"></head><body><script>${script}</script></body></html>`;
}
