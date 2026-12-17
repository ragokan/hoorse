// Tool call → display detail.
import { isRecord } from "@hoorse/protocol/guards";
import {
  MAX_TOOL_INLINE_IMAGE_BYTES,
  MAX_TOOL_INLINE_TOTAL_BYTES,
  inlineImageByteLength,
  toolResultAttachment,
} from "@hoorse/protocol/opencode/tool-attachment";
import type { AssistantTool, PermissionRequest, SyntheticMessage } from "../types";
import type { QuestionCard, ToolCallDetail, ToolImage } from "./chat-types";

function record(value: unknown): Record<string, unknown> {
  return isRecord(value) ? value : {};
}
function text(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}
function stateInput(tool: AssistantTool): unknown {
  return tool.state.input;
}
function stateMetadata(tool: AssistantTool): Record<string, unknown> | undefined {
  return "metadata" in tool.state ? tool.state.metadata : undefined;
}

// ---- tool-name.ts ----

function normalizeToolName(name: string): string {
  return name.trim().toLowerCase();
}

const DELEGATED_TOOLS = {
  delegation: [
    "hosts",
    "models",
    "peer_status",
    "subagent_list",
    "subagent_status",
    "subagent_wait",
    "subagent_cancel",
    "subagent_archive",
  ],
  web: ["webfetch", "websearch"],
} as const;
type DelegatedNamespace = keyof typeof DELEGATED_TOOLS;

/** Reads `delegation.hosts`, `delegation_hosts`, `web.websearch` or `web_websearch`. */
export function parseDelegatedToolName(
  name: string,
): { namespace: DelegatedNamespace; leaf: string } | null {
  const normalized = normalizeToolName(name);
  for (const namespace of Object.keys(DELEGATED_TOOLS) as DelegatedNamespace[]) {
    const prefix = normalized.slice(0, namespace.length + 1);
    if (prefix !== `${namespace}.` && prefix !== `${namespace}_`) continue;
    const leaf = normalized.slice(prefix.length);
    if ((DELEGATED_TOOLS[namespace] as readonly string[]).includes(leaf)) return { namespace, leaf };
  }
  return null;
}

// ---- media.ts ----

export function generatedMediaKind(name: string): "video" | "image" | undefined {
  if (name === "generate_video") return "video";
  if (name === "generate_image" || name === "experimental_image_generate") return "image";
  return undefined;
}

type GeneratedMedia = Extract<ToolCallDetail, { type: "generated_media" }>;

export function mediaWake(message: SyntheticMessage) {
  const metadata = message.metadata;
  if (typeof metadata?.source !== "string" || typeof metadata.jobID !== "string") return;
  const media = generatedMediaKind(metadata.source);
  if (!media) return;
  const state = metadata.state;
  if (state !== "completed" && state !== "cancelled" && state !== "error") return;
  const open = `<background-result kind="${media}" id="${metadata.jobID}" state="${state}">\n`;
  const close = "\n</background-result>";
  if (!message.text.startsWith(open) || !message.text.endsWith(close)) return;
  const output = message.text.slice(open.length, -close.length);
  const files = state === "completed" ? savedFiles(media, output, metadata.path) : [];
  const phase = { completed: "saved", cancelled: "canceled", error: "failed" } as const;
  const detail: GeneratedMedia = {
    type: "generated_media",
    media,
    phase: phase[state],
    paths: files,
    output: files.length ? undefined : output,
  };
  const status = { completed: "completed", cancelled: "canceled", error: "failed" } as const;
  return { metadata, toolName: metadata.source, detail, status: status[state] };
}

function savedFiles(media: GeneratedMedia["media"], body: string, path: unknown): string[] {
  if (media === "image") {
    const match = /^Image request finished\. Saved image: ([\s\S]+) \([^\n]+\)\.(?:\n|$)/.exec(body);
    if (match?.[1]) return [match[1]];
    const multi = /^Image request finished\. Saved (\d+) images: ([\s\S]+) \([^\n]+\)\.(?:\n|$)/.exec(body);
    return multi?.[2] ? numberedImages(multi[2], Number(multi[1])) : [];
  }
  const single = /^Video request finished\. Saved video: ([\s\S]+)\.$/.exec(body);
  if (single?.[1]) return [single[1]];
  const multi = /^Video request finished\. Saved (\d+) videos: ([\s\S]+)\.$/.exec(body);
  if (!multi?.[2] || typeof path !== "string" || !path) return [];
  const count = Number(multi[1]);
  if (count < 2 || count > (multi[2].length + 2) / (path.length + 2)) return [];
  const ext = /\.[^./\\]+$/.exec(path)?.[0] ?? "";
  const stem = path.slice(0, path.length - ext.length);
  const files = Array.from({ length: count }, (_, index) => (index === 0 ? path : `${stem}-${index}${ext}`));
  return files.join(", ") === multi[2] ? files : [];
}

/**
 * OpenCode 2.6.0 keeps every image a model returns: the first at its path, each other one beside it with `-1`, `-2`, …
 * before its own extension (its real format's). The first path's stem is what splits the comma-joined list, whatever
 * commas a path holds; a list that does not follow it reads as no files.
 */
function numberedImages(list: string, count: number): string[] {
  if (count < 2) return [];
  for (let end = list.indexOf(", "); end > 0; end = list.indexOf(", ", end + 1)) {
    const first = list.slice(0, end);
    const stem = first.slice(0, first.length - (/\.[^./\\]+$/.exec(first)?.[0].length ?? 0));
    const files = [first];
    let at = end + 2;
    for (let index = 1; index < count; index++) {
      const prefix = `${stem}-${index}`;
      const ext = list.startsWith(prefix, at) ? /^\.[A-Za-z0-9]+/.exec(list.slice(at + prefix.length))?.[0] : undefined;
      if (!ext) break;
      files.push(prefix + ext);
      at += prefix.length + ext.length;
      if (index < count - 1) {
        if (!list.startsWith(", ", at)) break;
        at += 2;
      }
    }
    if (files.length === count && at === list.length) return files;
  }
  return [];
}

// ---- result-images.ts ----

export function toolImages(tool: AssistantTool): ToolImage[] | undefined {
  const state = tool.state;
  if (!("content" in state)) return;
  const images: ToolImage[] = [];
  let inlineBytes = 0;
  for (const part of state.content ?? []) {
    const image = toolResultAttachment(part);
    if (!image) continue;
    if (image.kind === "image" && !image.uri.startsWith("media:")) {
      const bytes = inlineImageByteLength(image.uri);
      if (!bytes || bytes > MAX_TOOL_INLINE_IMAGE_BYTES || inlineBytes + bytes > MAX_TOOL_INLINE_TOTAL_BYTES)
        continue;
      inlineBytes += bytes;
    }
    images.push(image);
    if (images.length === 16) break;
  }
  return images.length ? images : undefined;
}

// ---- question outcomes ----

function unansweredOutcome(state: Extract<AssistantTool["state"], { status: "completed" | "error" }>): QuestionCard["outcome"] {
  if (state.status !== "error") return "unavailable";
  if (state.error.type !== "aborted") return "failed";
  return state.error.message === "The user dismissed this question" ? "dismissed" : "canceled";
}

function optionLabels(options: unknown): string[] {
  if (!Array.isArray(options)) return [];
  return options.flatMap((option) => (isRecord(option) && typeof option.label === "string" ? [option.label] : []));
}

/** Read only persisted tool data: both human and delegation replies use native form.reply. */
export function settledQuestion(tool: AssistantTool, output: string | undefined): QuestionCard | undefined {
  const state = tool.state;
  if (state.status !== "completed" && state.status !== "error") return;
  const asked = state.input.questions;
  if (!Array.isArray(asked)) return;
  const metadata = state.metadata;
  const answers = Array.isArray(metadata?.answers) ? (metadata.answers as unknown[]) : [];
  const questions: QuestionCard["questions"] = [];
  for (const [index, entry] of asked.entries()) {
    if (!isRecord(entry) || typeof entry.question !== "string" || !entry.question.trim()) continue;
    const given = answers[index];
    const values = Array.isArray(given)
      ? given.filter((value): value is string => typeof value === "string" && value.trim().length > 0)
      : [];
    questions.push({ key: `q${index}`, question: entry.question, answers: values, optionLabels: optionLabels(entry.options) });
  }
  if (!questions.length) return;
  if (state.status === "completed" && Array.isArray(metadata?.answers))
    return { type: "question", outcome: "answered", questions };
  const notice = state.status === "error" ? state.error.message : output;
  const outcome = unansweredOutcome(state);
  return { type: "question", outcome, questions, ...(notice ? { notice } : {}) };
}

// ---- display/execute.ts (delegatedCallFailed) ----

export function readDelegatedCalls(metadata: Record<string, unknown> | undefined) {
  const recorded = metadata?.toolCalls;
  if (!Array.isArray(recorded) || recorded.length === 0) return undefined;
  const calls: { namespace: DelegatedNamespace; leaf: string; input: Record<string, unknown>; failed: boolean; interrupted: boolean }[] = [];
  for (const call of recorded) {
    if (!isRecord(call) || typeof call.tool !== "string") return undefined;
    const name = parseDelegatedToolName(call.tool);
    if (!name) return undefined;
    calls.push({
      ...name,
      input: isRecord(call.input) ? call.input : {},
      failed: call.status === "error",
      interrupted: call.status === "interrupted",
    });
  }
  return calls;
}

/** Whether a script that reached only delegation or web tools made a call that failed. */
export function delegatedCallFailed(metadata: Record<string, unknown> | undefined): boolean {
  return readDelegatedCalls(metadata)?.some((call) => call.failed) === true;
}

/** Whether a script that reached only delegation or web tools made a call that was interrupted. */
export function delegatedCallInterrupted(metadata: Record<string, unknown> | undefined): boolean {
  return readDelegatedCalls(metadata)?.some((call) => call.interrupted) === true;
}

// ---- opencode.ts ----

function uniqueFilePaths(entries: readonly unknown[]): string[] {
  const paths = new Set<string>();
  for (const entry of entries) {
    const filePath = text(record(entry).file);
    if (filePath) paths.add(filePath);
  }
  return [...paths];
}

function readContent(output: string | undefined, offset: unknown) {
  const fallback = { content: output, offset: typeof offset === "number" ? offset : undefined };
  if (!output) return fallback;
  const match = output.match(
    /^Read (file|directory) .+, (?:(?:lines|entries) (\d+)-\d+|0 (?:lines|entries))(?:\r?\n([\s\S]*))?$/,
  );
  if (!match) return fallback;
  const startLine = match[2] ? Number(match[2]) : (fallback.offset ?? 1);
  const lines = (match[3] ?? "").replace(/\r\n/g, "\n").split("\n");
  if (lines.at(-1) === "") lines.pop();
  // Native Read appends unnumbered truncation notices after the source lines.
  const content =
    match[1] === "directory"
      ? lines
      : lines.map((line, index) => {
          const prefix = `${startLine + index}:`;
          if (!line.startsWith(prefix)) return line;
          const rest = line.slice(prefix.length);
          return rest.startsWith(" ") ? rest.slice(1) : rest;
        });
  return { content: content.join("\n"), offset: startLine };
}

function fileToolDetail(tool: AssistantTool, output: string | undefined): ToolCallDetail | undefined {
  const input = record(stateInput(tool));
  const metadata = stateMetadata(tool);
  const path = text(input.path) ?? "";
  switch (tool.name) {
    case "read":
      return {
        type: "read",
        filePath: path,
        ...readContent(output, input.offset),
        limit: typeof input.limit === "number" ? input.limit : undefined,
      };
    case "write":
      return { type: "write", filePath: path, content: text(input.content) };
    case "edit":
    case "patch": {
      const files = Array.isArray(metadata?.files) ? (metadata.files as unknown[]) : [];
      const filePaths = uniqueFilePaths(files);
      const patchText = text(input.patchText);
      return {
        type: "edit",
        filePath: path || filePaths[0] || (patchText && extractApplyPatchPrimaryFilePath(patchText)) || "",
        ...(filePaths.length > 1 ? { filePaths } : {}),
        oldString: text(input.oldString),
        newString: text(input.newString),
        unifiedDiff:
          files
            .map((file) => text(record(file).patch))
            .filter(Boolean)
            .join("\n") || (patchText ? applyPatchToUnifiedDiff(patchText) : undefined),
      };
    }
  }
  return undefined;
}

export function openCodeToolDetail(tool: AssistantTool, output: string | undefined): ToolCallDetail {
  const detail =
    generatedMediaDetail(tool, output) ??
    (tool.name === "question" ? (settledQuestion(tool, output) ?? questionToolDetail(tool)) : undefined) ??
    textToolDetail(tool, output);
  const files = "content" in tool.state ? tool.state.content?.filter((part) => part.type === "file") : [];
  return files?.length ? ({ ...detail, files } as ToolCallDetail) : detail;
}

function generatedMediaDetail(tool: AssistantTool, output: string | undefined): ToolCallDetail | undefined {
  const media = generatedMediaKind(tool.name);
  if (!media) return;
  const state = tool.state;
  const queued = state.status === "completed" && typeof state.metadata?.jobID === "string";
  let phase: GeneratedMedia["phase"] = "rendering";
  if (state.status === "completed") phase = queued ? "queued" : "saved";
  if (state.status === "error") phase = state.error.type === "aborted" ? "canceled" : "failed";
  return {
    type: "generated_media",
    media,
    phase,
    paths: [],
    prompt: text(record(state.input).prompt),
    output: queued ? "Rendering continues in the background." : output,
  };
}

/** The detail a permission card shows: its diff, else the tool call's own detail. */
export function openCodePermissionToolDetail(request: PermissionRequest, tool?: AssistantTool): ToolCallDetail | undefined {
  const files = record(request.metadata).files;
  const changes = (Array.isArray(files) ? files : []).flatMap((value) => {
    const file = record(value);
    const patch = text(file.patch);
    return patch ? [{ file: text(file.file), patch }] : [];
  });
  if (changes.length) {
    const filePaths = uniqueFilePaths(changes);
    return {
      type: "edit",
      filePath: changes[0]?.file ?? request.resources[0] ?? "",
      ...(filePaths.length > 1 ? { filePaths } : {}),
      unifiedDiff: changes.map((change) => change.patch).join("\n"),
    };
  }
  if (!tool) return undefined;
  const detail = openCodeToolDetail(tool, undefined);
  return detail.type === "read" && !detail.content ? undefined : detail;
}

function textToolDetail(tool: AssistantTool, output: string | undefined): ToolCallDetail {
  const file = fileToolDetail(tool, output);
  if (file) return file;
  const input = record(stateInput(tool));
  const metadata = stateMetadata(tool);
  // An Agent that denies `execute` gets the web tools as direct calls named `web_<name>`.
  const delegated = parseDelegatedToolName(tool.name);
  switch (delegated?.namespace === "web" ? delegated.leaf : tool.name) {
    case "shell":
      return {
        type: "shell",
        command: text(input.command) ?? "",
        output,
        cwd: text(input.workdir),
        exitCode: typeof metadata?.exit === "number" ? metadata.exit : undefined,
      };
    case "subagent":
      return {
        type: "sub_agent",
        subAgentType: text(input.agent),
        description: text(input.description),
        prompt: text(input.prompt),
        host: text(input.host),
        childSessionId: text(metadata?.sessionID),
        log: output,
      };
    case "webfetch":
      return webToolDetail("webfetch", input, output);
    case "websearch":
      return webToolDetail("websearch", input, output);
    case "grep":
    case "glob":
      return searchToolDetail(tool, output);
    case "skill":
      return {
        type: "plain_text",
        label: text(input.id) ?? text(metadata?.name) ?? text(input.name),
        icon: "sparkles",
        text: output,
      };
    default:
      return { type: "unknown", input: tool.state.input, output: output ?? null };
  }
}

/** The fetch or search detail of a web tool, whether it was called directly or from a script. */
export function webToolDetail(tool: "webfetch" | "websearch", input: Record<string, unknown>, output?: string): ToolCallDetail {
  return tool === "webfetch"
    ? { type: "fetch", url: text(input.url) ?? "", result: output }
    : { type: "search", toolName: "web_search", query: text(input.query) ?? "", content: output };
}

function questionToolDetail(tool: AssistantTool): ToolCallDetail | undefined {
  const questions = record(stateInput(tool)).questions;
  if (!Array.isArray(questions)) return undefined;
  const asked = questions.flatMap((entry) => {
    const question = text(record(entry).question);
    return question ? [question] : [];
  });
  if (!asked.length) return undefined;
  const label = asked.length === 1 ? asked[0] : `${asked.length} questions`;
  return { type: "plain_text", label, text: asked.join("\n\n") };
}

function parseApplyPatchDirective(line: string): { kind: "add" | "update" | "delete"; path: string } | null {
  const trimmed = line.trim();
  if (trimmed.startsWith("*** Add File:")) return { kind: "add", path: trimmed.replace("*** Add File:", "").trim() };
  if (trimmed.startsWith("*** Update File:"))
    return { kind: "update", path: trimmed.replace("*** Update File:", "").trim() };
  if (trimmed.startsWith("*** Delete File:"))
    return { kind: "delete", path: trimmed.replace("*** Delete File:", "").trim() };
  return null;
}

function extractApplyPatchPrimaryFilePath(patchText: string): string | undefined {
  for (const line of patchText.split(/\r?\n/)) {
    const directive = parseApplyPatchDirective(line);
    if (directive?.path) return directive.path;
  }
  return undefined;
}

function normalizeDiffHeaderPath(rawPath: string): string {
  return rawPath.trim().replace(/^["']+|["']+$/g, "");
}

function applyPatchToUnifiedDiff(patchText: string): string {
  const lines = patchText.replace(/\r\n/g, "\n").split("\n");
  const output: string[] = [];
  let sawDiffContent = false;
  for (const line of lines) {
    const directive = parseApplyPatchDirective(line);
    if (directive) {
      const filePath = normalizeDiffHeaderPath(directive.path);
      if (filePath.length > 0) {
        if (output.length > 0 && output[output.length - 1] !== "") output.push("");
        const left = directive.kind === "add" ? "/dev/null" : `a/${filePath}`;
        const right = directive.kind === "delete" ? "/dev/null" : `b/${filePath}`;
        output.push(`diff --git a/${filePath} b/${filePath}`);
        output.push(`--- ${left}`);
        output.push(`+++ ${right}`);
        sawDiffContent = true;
      }
      continue;
    }
    const trimmed = line.trim();
    if (
      trimmed === "*** Begin Patch" ||
      trimmed === "*** End Patch" ||
      trimmed === "*** End of File" ||
      trimmed.startsWith("*** Move to:")
    )
      continue;
    if (
      line.startsWith("@@") ||
      line.startsWith("+") ||
      line.startsWith("-") ||
      line.startsWith(" ") ||
      line.startsWith("\\ No newline at end of file")
    ) {
      output.push(line);
      sawDiffContent = true;
    }
  }
  if (!sawDiffContent) return patchText;
  const normalized = output.join("\n").trim();
  return normalized.length > 0 ? normalized : patchText;
}

function searchToolDetail(tool: AssistantTool, output: string | undefined): ToolCallDetail {
  const input = record(stateInput(tool));
  const metadata = stateMetadata(tool);
  return {
    type: "search",
    toolName: tool.name === "glob" ? "glob" : "grep",
    query: text(input.pattern) ?? "",
    content: output,
    ...(typeof metadata?.matches === "number" ? { numMatches: metadata.matches } : {}),
    ...(typeof metadata?.count === "number" ? { numFiles: metadata.count } : {}),
    ...(typeof metadata?.truncated === "boolean" ? { truncated: metadata.truncated } : {}),
  };
}
