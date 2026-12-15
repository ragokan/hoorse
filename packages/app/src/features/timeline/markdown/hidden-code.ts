// Whether a Markdown source may hold hidden characters in code, and their reveal in code and in
// copied link destinations. The parse is @lezer/markdown, as in the composer's skill-mention.ts: FencedCode,
// InlineCode and CodeBlock are mdast's `code`; a link's destination is its URL child, an autolink
// its Autolink node, a definition its LinkReference block.
import type { SyntaxNodeRef } from "@lezer/common";
import { parser as commonMark } from "@lezer/markdown";
import { hasHiddenCharacters, showHiddenCharacters } from "@hoorse/protocol/hidden-characters";
import { normalizeMarkdownHtml } from "./normalize-html";

interface SourceEdit {
  start: number;
  end: number;
  text: string;
}

/** Enough of code.ts `mayHaveHiddenCode`: a code shape and a hidden character somewhere. */
export function mayHaveHiddenCode(source: string): boolean {
  return /`|~~~| {4}|\t/.test(source) && hasHiddenCharacters(source);
}

/** The `[start, end)` source offsets of each code block and inline code span (code.ts `codeRanges`). */
export function markdownCodeRanges(source: string): [number, number][] {
  const ranges: [number, number][] = [];
  commonMark.parse(source).iterate({
    enter: (node) => {
      if (node.name !== "FencedCode" && node.name !== "InlineCode" && node.name !== "CodeBlock") return;
      ranges.push([node.from, node.to]);
    },
  });
  return ranges;
}

function revealedCodeEdits(source: string): SourceEdit[] {
  return markdownCodeRanges(source).flatMap(([start, end]) => {
    const code = source.slice(start, end);
    const revealed = showHiddenCharacters(code);
    return revealed === code ? [] : [{ start, end, text: revealed }];
  });
}

function applyEdits(source: string, edits: SourceEdit[]): string {
  let revealed = source;
  for (const edit of [...edits].sort((a, b) => b.start - a.start)) {
    revealed = revealed.slice(0, edit.start) + edit.text + revealed.slice(edit.end);
  }
  return revealed;
}

/**
 * The source with hidden characters in code written out (components/markdown/source.ts
 * `revealedCodeEdits`): what the reply shows. Prose is left as written, as the source leaves it.
 */
export function revealHiddenCode(source: string): string {
  if (!mayHaveHiddenCode(source)) return source;
  return applyEdits(source, revealedCodeEdits(source));
}

/** Reveals one destination's hidden characters (code.ts `revealDestination`). */
function revealDestination(source: string, start: number, end: number, angle: boolean): SourceEdit[] {
  const raw = source.slice(start, end);
  if (showHiddenCharacters(raw) === raw) return [];
  // Angle destinations require escaped markers; preserve the author's other escapes.
  let text = "";
  let backslashes = 0;
  for (const character of raw) {
    const marker = showHiddenCharacters(character);
    if (marker !== character) {
      // A literal backslash before a control must not escape the marker's punctuation.
      if (backslashes % 2 === 1) text += "\\";
      text += angle ? marker.replace(/[<>]/g, "\\$&") : marker;
    } else {
      text += character;
    }
    backslashes = character === "\\" ? backslashes + 1 : 0;
  }
  return [{ start, end, text }];
}

/** A link label's identity (CommonMark matching): whitespace collapsed, case folded. */
function normalizeLabel(label: string): string {
  return label.replace(/\s+/g, " ").trim().toLowerCase();
}

interface ChildRange {
  name: string;
  from: number;
  to: number;
}

function childrenOf(node: SyntaxNodeRef): ChildRange[] {
  const children: ChildRange[] = [];
  for (let child = node.node.firstChild; child; child = child.nextSibling) {
    children.push({ name: child.type.name, from: child.from, to: child.to });
  }
  return children;
}

/** The label a link or image names: its `[label]` reference, else its own text for a shortcut. */
function linkLabel(source: string, node: SyntaxNodeRef): string | null {
  const reference = childrenOf(node).find((child) => child.name === "LinkLabel");
  if (reference) {
    const inner = source.slice(reference.from + 1, reference.to - 1);
    if (inner.trim()) return normalizeLabel(inner);
  }
  // A shortcut (or collapsed) link: scan its first bracket pair, nesting and escapes kept.
  const openBracket = source.indexOf("[", node.from);
  if (openBracket < 0 || openBracket >= node.to) return null;
  let depth = 0;
  for (let at = openBracket; at < node.to; at += 1) {
    const character = source[at]!;
    if (character === "\\") {
      at += 1;
      continue;
    }
    if (character === "[") depth += 1;
    else if (character === "]") {
      depth -= 1;
      if (depth === 0) return normalizeLabel(source.slice(openBracket + 1, at));
    }
  }
  return null;
}

/**
 * Reveal executable code and authored link destinations before Copy turn joins messages
 * (code.ts `revealMarkdownForCopy`): a destination hidden characters ride in is written out, an
 * autolink becomes an explicit link showing its markers, and only destinations a link in the text
 * references are edited. Image destinations stay as written, as the source leaves them.
 */
export function revealMarkdownForCopy(source: string): string {
  const normalized = normalizeMarkdownHtml(source);
  const mayHaveLinks = normalized.includes("]") || normalized.includes("<");
  if (!hasHiddenCharacters(normalized)) return source;
  if (!mayHaveHiddenCode(normalized) && !mayHaveLinks) return source;

  const linkEdits: SourceEdit[] = [];
  const definitions = new Map<string, SourceEdit[]>();
  const references = new Set<string>();
  const autolinks: [number, number][] = [];

  // One walk with the parent stack: a destination belongs to the link holding it.
  const stack: string[] = [];
  commonMark.parse(normalized).iterate({
    enter: (node) => {
      const parent = stack[stack.length - 1];
      if (node.name === "URL" && parent === "Link") {
        const angle = normalized[node.from] === "<" && normalized[node.to - 1] === ">";
        const start = angle ? node.from + 1 : node.from;
        const end = angle ? node.to - 1 : node.to;
        linkEdits.push(...revealDestination(normalized, start, end, angle));
      }
      if (node.name === "Autolink") autolinks.push([node.from, node.to]);
      if (node.name === "Link" || node.name === "Image") {
        const label = linkLabel(normalized, node);
        if (label) references.add(label);
      }
      if (node.name === "LinkReference") {
        const children = childrenOf(node);
        const labelNode = children.find((child) => child.name === "LinkLabel");
        const urlNode = children.find((child) => child.name === "URL");
        if (labelNode && urlNode) {
          const label = normalizeLabel(normalized.slice(labelNode.from + 1, labelNode.to - 1));
          if (!definitions.has(label)) {
            const angle = normalized[urlNode.from] === "<" && normalized[urlNode.to - 1] === ">";
            const start = angle ? urlNode.from + 1 : urlNode.from;
            const end = angle ? urlNode.to - 1 : urlNode.to;
            definitions.set(label, revealDestination(normalized, start, end, angle));
          }
        }
      }
      stack.push(node.name);
    },
    leave: () => {
      stack.pop();
    },
  });

  for (const [start, end] of autolinks) {
    const raw = normalized.slice(start + 1, end - 1);
    const revealed = showHiddenCharacters(raw);
    if (revealed === raw) continue;
    // Autolinks do not process escapes. Use an explicit link for visible markers.
    const label = revealed.replace(/[\\[\]<>`*_~&]/g, "\\$&");
    const destination = revealed.replace(/[\\<>&]/g, "\\$&");
    let editStart = start;
    let prefix = "";
    if (normalized[start - 1] === "!") {
      let beforeBang = start - 2;
      while (normalized[beforeBang] === "\\") beforeBang -= 1;
      if ((start - 2 - beforeBang) % 2 === 0) {
        editStart -= 1;
        prefix = "\\!";
      }
    }
    linkEdits.push({ start: editStart, end, text: `${prefix}[${label}](<${destination}>)` });
  }
  for (const reference of references) linkEdits.push(...(definitions.get(reference) ?? []));

  const edits = [...revealedCodeEdits(normalized), ...linkEdits];
  if (edits.length === 0) return source;
  return applyEdits(normalized, edits);
}