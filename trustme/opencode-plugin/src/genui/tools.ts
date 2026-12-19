// The four Generative UI tools (INTERFACES §6-7): render_spec, show_widget, edit_widget and
// read_me. Subagents cannot show UI; the tool inputs are the stored UI the app renders, so a
// reload or another viewer shows the same thing. Patch bases and widget bases come from this
// plugin's own session cache, seeded from the session's stored calls when the plugin restarts.
import type { Plugin } from "@opencode/plugin";
import type { Info, ToolContext } from "@opencode/plugin/promise/tool";
import {
  applySpecCall,
  applySpecPatches,
  applyWidgetEdits,
  GENUI_CATALOG,
  GENUI_MAX_JSON_BYTES,
  GENUI_MAX_TITLE_LENGTH,
  genuiJsonBytes,
  genuiToolName,
  specBefore,
  validateGenuiSpec,
  widgetBefore,
  type GenuiSpec,
  type JsonPatchOp,
  type StoredGenuiCall,
  type WidgetEdit,
} from "../../../../packages/protocol/src/trustme/genui-core";
import { genuiGuide, UI_SHOWN } from "./guide";
import { chartKinds } from "./instructions";

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function cap(text: string, max = 4000): string {
  return text.length > max ? text.slice(0, max - 1) + "…" : text;
}

function parsePatches(raw: readonly unknown[]): JsonPatchOp[] {
  const patches: JsonPatchOp[] = [];
  for (const [index, patch] of raw.entries()) {
    if (!isRecord(patch))
      throw new Error(`Fix the input and call again: patches[${index}] must be an object`);
    if (patch.op !== "add" && patch.op !== "replace" && patch.op !== "remove")
      throw new Error(
        `Fix the input and call again: patches[${index}].op must be add, replace or remove`,
      );
    if (typeof patch.path !== "string" || (patch.path !== "" && !patch.path.startsWith("/")))
      throw new Error(
        `Fix the input and call again: patches[${index}].path must be a JSON Pointer`,
      );
    if (patch.op !== "remove" && patch.value === undefined)
      throw new Error(
        `Fix the input and call again: patches[${index}].value is required for ${patch.op}`,
      );
    patches.push({
      op: patch.op,
      path: patch.path,
      ...(patch.value === undefined ? {} : { value: patch.value }),
    });
  }
  return patches;
}

function titleOf(input: unknown): string {
  const title = isRecord(input) ? input.title : undefined;
  if (typeof title !== "string") throw new Error("Fix the input and call again: title is required");
  if (title.length < 1 || title.length > GENUI_MAX_TITLE_LENGTH || /[\r\n]/.test(title))
    throw new Error(
      `Fix the input and call again: title must be 1 to ${GENUI_MAX_TITLE_LENGTH} characters on one line`,
    );
  return title;
}

function checkSize(input: unknown, what: string): void {
  let bytes: number;
  try {
    bytes = genuiJsonBytes(input);
  } catch {
    throw new Error(`Fix the input and call again: ${what} must be valid JSON`);
  }
  if (bytes > GENUI_MAX_JSON_BYTES)
    throw new Error(
      `Fix the input and call again: ${what} must be at most ${GENUI_MAX_JSON_BYTES} bytes of JSON (got ${bytes})`,
    );
}

const SUBAGENT_REFUSAL =
  "Subagents can't show UI. Return what to show in your report; the agent shows it.";

interface CachedUi {
  spec?: GenuiSpec;
  widget?: string;
}

async function readCalls(
  ctx: Plugin.Context,
  sessionID: string,
  currentID: string,
): Promise<StoredGenuiCall[]> {
  const messages = await ctx.session.context({ sessionID });
  const calls: StoredGenuiCall[] = [];
  for (const message of messages) {
    if (message.type !== "assistant") continue;
    for (const part of message.content) {
      if (part.type !== "tool") continue;
      const kind = genuiToolName(part.name);
      if (!kind || kind === "read_me") continue;
      if (part.id === currentID) continue;
      const state = part.state;
      if (!isRecord(state) || state.status === "streaming" || !isRecord(state.input)) continue;
      calls.push({
        name: part.name,
        toolUseId: part.id,
        input: state.input,
        messageId: message.id,
        failed: state.status === "error",
      });
    }
  }
  return calls;
}

/** Whether the call runs in a subagent's session, whose chat the household doesn't see. */
export async function isSubagent(
  ctx: Pick<Plugin.Context, "session">,
  context: ToolContext,
): Promise<boolean> {
  try {
    const session = await ctx.session.get({ sessionID: context.sessionID });
    const parent = (session as { parentID?: unknown }).parentID;
    return typeof parent === "string" && parent !== "";
  } catch {
    return false;
  }
}

export function createGenuiTools(ctx: Plugin.Context): Info[] {
  const cache = new Map<string, CachedUi>();
  const cacheKey = (sessionID: string, title: string) => sessionID + "\u0000" + title;

  async function ensureSpecBase(
    sessionID: string,
    title: string,
    currentID: string,
  ): Promise<GenuiSpec | undefined> {
    const cached = cache.get(cacheKey(sessionID, title));
    if (cached?.spec) return cached.spec;
    try {
      const calls = await readCalls(ctx, sessionID, currentID);
      const spec = specBefore(calls, title).spec;
      if (spec) cache.set(cacheKey(sessionID, title), { ...cached, spec });
      return spec;
    } catch {
      return undefined;
    }
  }

  async function ensureWidgetBase(
    sessionID: string,
    title: string,
    currentID: string,
  ): Promise<string | undefined> {
    const cached = cache.get(cacheKey(sessionID, title));
    if (cached?.widget !== undefined) return cached.widget;
    try {
      const calls = await readCalls(ctx, sessionID, currentID);
      const widget = widgetBefore(calls, title)?.code;
      if (widget !== undefined) cache.set(cacheKey(sessionID, title), { ...cached, widget });
      return widget;
    } catch {
      return undefined;
    }
  }

  async function refuseSubagent(context: ToolContext): Promise<void> {
    if (await isSubagent(ctx, context)) throw new Error(SUBAGENT_REFUSAL);
  }

  const render_spec: Info = {
    name: "render_spec",
    description: `Show a structured interactive UI card to the person: header, text, cards, rows, tables, charts (${chartKinds.join(", ")}), forms, checklists, buttons and more, drawn natively from the catalog. Pass 'spec' the first time for a title; later pass only 'patches' (RFC 6902 add/replace/remove) to change the latest spec with that title. Call read_me for the catalog and rules. Answer with a short summary, not a repeat of the card.`,
    options: { codemode: false },
    input: {
      type: "object",
      additionalProperties: false,
      required: ["title"],
      properties: {
        title: {
          type: "string",
          description:
            "A short title; patches and later renders with the same title build on each other.",
        },
        spec: { type: "object", description: "The complete spec: { root, elements, state? }." },
        patches: {
          type: "array",
          description:
            "RFC 6902 add/replace/remove operations applied to the latest spec with this title.",
          items: {
            type: "object",
            required: ["op", "path"],
            properties: {
              op: { enum: ["add", "replace", "remove"] },
              path: { type: "string" },
              value: {},
            },
          },
        },
      },
    },
    async execute(input, context) {
      await refuseSubagent(context);
      const title = titleOf(input);
      checkSize(input, "the render_spec input");
      const args = isRecord(input) ? input : {};
      const hasSpec = args.spec !== undefined;
      const hasPatches = args.patches !== undefined;
      if (hasSpec === hasPatches)
        throw new Error("Fix the input and call again: pass exactly one of spec or patches");
      const key = cacheKey(context.sessionID, title);
      if (hasSpec) {
        if (!isRecord(args.spec))
          throw new Error("Fix the input and call again: spec must be an object");
        const spec = applySpecCall({ spec: args.spec }, undefined);
        if (!spec)
          throw new Error("Fix the input and call again: spec must have root and elements");
        const issues = validateGenuiSpec(spec);
        if (issues.length)
          throw new Error(
            cap(
              `The spec "${title}" has problems. Fix them with patches for the same title, or pass a corrected spec.\n${issues.map((issue) => "- " + issue).join("\n")}`,
            ),
          );
        cache.set(key, { ...cache.get(key), spec });
        return { content: [{ type: "text", text: UI_SHOWN }] };
      }
      if (!Array.isArray(args.patches))
        throw new Error("Fix the input and call again: patches must be an array");
      const patches = parsePatches(args.patches);
      const base = await ensureSpecBase(context.sessionID, title, context.id);
      if (!base)
        throw new Error(
          `No earlier spec titled "${title}" was found to patch. Pass the complete spec instead, or patch a title you showed in this session.`,
        );
      const spec = applySpecPatches(base, patches);
      const issues = validateGenuiSpec(spec);
      if (issues.length)
        throw new Error(
          cap(
            `The spec "${title}" has problems after the patches. Fix them with patches for the same title.\n${issues.map((issue) => "- " + issue).join("\n")}`,
          ),
        );
      cache.set(key, { ...cache.get(key), spec });
      return { content: [{ type: "text", text: UI_SHOWN }] };
    },
  };

  const show_widget: Info = {
    name: "show_widget",
    description:
      "Show model-written HTML as a sealed interactive widget in the conversation (no network, no CDN; inline scripts/styles and the app's CSS variables work). Call read_me for the widget rules. Use edit_widget to change the latest widget with the same title.",
    options: { codemode: false },
    input: {
      type: "object",
      additionalProperties: false,
      required: ["title", "html"],
      properties: {
        title: {
          type: "string",
          description:
            "A short title; edits and later shows with the same title build on each other.",
        },
        html: {
          type: "string",
          description: "The widget's HTML (at most 64 KB), with styles and scripts inline.",
        },
      },
    },
    async execute(input, context) {
      await refuseSubagent(context);
      const title = titleOf(input);
      checkSize(input, "the show_widget input");
      const html = isRecord(input) ? input.html : undefined;
      if (typeof html !== "string" || html.trim() === "")
        throw new Error("Fix the input and call again: html must be non-empty HTML");
      const key = cacheKey(context.sessionID, title);
      cache.set(key, { ...cache.get(key), widget: html });
      return { content: [{ type: "text", text: UI_SHOWN }] };
    },
  };

  const edit_widget: Info = {
    name: "edit_widget",
    description:
      "Edit the latest widget with this title by replacing old text with new text in its HTML. Every old text must occur; each edit is applied in order. Call show_widget first if there is no widget with the title yet.",
    options: { codemode: false },
    input: {
      type: "object",
      additionalProperties: false,
      required: ["title", "edits"],
      properties: {
        title: { type: "string", description: "The widget's title." },
        edits: {
          type: "array",
          minItems: 1,
          maxItems: 50,
          items: {
            type: "object",
            required: ["old", "new"],
            additionalProperties: false,
            properties: {
              old: {
                type: "string",
                description: "Existing text to replace; must appear in the widget.",
              },
              new: { type: "string", description: "Replacement text." },
            },
          },
        },
      },
    },
    async execute(input, context) {
      await refuseSubagent(context);
      const title = titleOf(input);
      checkSize(input, "the edit_widget input");
      const edits = isRecord(input) ? input.edits : undefined;
      if (!Array.isArray(edits) || edits.length < 1 || edits.length > 50)
        throw new Error("Fix the input and call again: edits must contain 1 to 50 edits");
      const base = await ensureWidgetBase(context.sessionID, title, context.id);
      if (base === undefined)
        throw new Error(
          `No widget titled "${title}" was found to edit. Call show_widget with that title first.`,
        );
      const widgetEdits: WidgetEdit[] = [];
      for (const [index, edit] of edits.entries()) {
        if (!isRecord(edit) || typeof edit.old !== "string" || typeof edit.new !== "string")
          throw new Error(
            `Fix the edits and call again: edit ${index + 1}: old and new must be strings`,
          );
        widgetEdits.push({ old: edit.old, new: edit.new });
      }
      const applied = applyWidgetEdits(base, widgetEdits);
      if (!applied.ok) throw new Error(`Fix the edits and call again: ${applied.error}`);
      const key = cacheKey(context.sessionID, title);
      cache.set(key, { ...cache.get(key), widget: applied.code });
      return {
        content: [
          { type: "text", text: `Updated "${title}" (${edits.length} edits). ${UI_SHOWN}` },
        ],
      };
    },
  };

  const read_me: Info = {
    name: "read_me",
    description: `Load the Generative UI guide: how to write a render_spec spec (format, bindings, actions, checklist ticks), the full ${Object.keys(GENUI_CATALOG.components).length}-component catalog with every prop, and the sealed widget rules. Call it before the first spec or widget you write; do not repeat it in every turn.`,
    options: { codemode: false },
    input: { type: "object", additionalProperties: false, properties: {} },
    async execute(_input, context) {
      await refuseSubagent(context);
      return { content: [{ type: "text", text: genuiGuide() }] };
    },
  };

  return [render_spec, show_widget, edit_widget, read_me];
}

/** Registers the four GenUI tools on the Trustme plugin's OpenCode instance. */
export async function registerGenui(ctx: Plugin.Context): Promise<void> {
  const list = createGenuiTools(ctx);
  await ctx.tool.transform((editor) => {
    for (const tool of list) editor.add(tool);
  });
}
