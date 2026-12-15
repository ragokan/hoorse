// Front matter is read in the flat form it takes in practice (`key: value`, inline `[a, b]` lists and
// `- item` block lists), not as full YAML; anything else reads as no front matter.

interface MarkdownFrontMatterRow {
  key: string;
  value: string;
}

export interface MarkdownPreviewDocument {
  frontMatter: MarkdownFrontMatterRow[];
  body: string;
}

const FRONT_MATTER_PATTERN = /^﻿?---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/;

/**
 * Longer front matter stays in the document unparsed (the source's cap: YAML's duplicate-key check
 * grows with the square of the key count).
 */
export const MAX_FRONT_MATTER_LENGTH = 64 * 1024;

export function parseMarkdownPreviewDocument(source: string): MarkdownPreviewDocument {
  const match = FRONT_MATTER_PATTERN.exec(source);
  // Front matter too long to parse stays in the body, as front matter that fails to parse does.
  if (!match || (match[1] ?? "").length > MAX_FRONT_MATTER_LENGTH) return { frontMatter: [], body: source };
  const rows = parseFlatYaml(match[1] ?? "");
  if (!rows) return { frontMatter: [], body: source };
  return { frontMatter: rows, body: source.slice(match[0].length) };
}

function unquote(value: string): string {
  const trimmed = value.trim();
  if ((trimmed.startsWith('"') && trimmed.endsWith('"')) || (trimmed.startsWith("'") && trimmed.endsWith("'"))) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

function scalar(value: string): string {
  const v = unquote(value);
  if (v === "~" || v === "") return "null";
  return v;
}

function parseFlatYaml(text: string): MarkdownFrontMatterRow[] | null {
  const rows: MarkdownFrontMatterRow[] = [];
  let list: { key: string; items: string[] } | null = null;
  const flush = () => {
    if (list) rows.push({ key: list.key, value: list.items.join(", ") });
    list = null;
  };
  for (const raw of text.split(/\r?\n/)) {
    if (!raw.trim() || raw.trim().startsWith("#")) continue;
    const item = /^\s+-\s+(.*)$/.exec(raw) ?? /^-\s+(.*)$/.exec(raw);
    if (item && list) {
      (list as { items: string[] }).items.push(scalar(item[1] ?? ""));
      continue;
    }
    const pair = /^([^\s:#][^:]*):(?:\s+(.*))?$/.exec(raw);
    if (!pair) return null;
    flush();
    const key = (pair[1] ?? "").trim();
    const value = (pair[2] ?? "").trim();
    if (!value) {
      list = { key, items: [] };
      continue;
    }
    if (value.startsWith("[") && value.endsWith("]")) {
      rows.push({ key, value: value.slice(1, -1).split(",").map((part) => scalar(part)).filter((part) => part !== "null").join(", ") });
    } else if (value.startsWith("{") || value.startsWith("|") || value.startsWith(">")) {
      return null;
    } else {
      rows.push({ key, value: scalar(value) });
    }
  }
  flush();
  return rows.map((row) => (row.value === "" ? { ...row, value: "null" } : row));
}