// @ts-nocheck -- Bun script, not app code: `nsh check` typechecks scripts/*.ts, and node types are
// intentionally not a dependency (like the .mjs scripts, which it skips).
// Regenerates the MD4C side of the single-tilde oracle fixture
// (src/features/timeline/markdown/tilde-oracle.fixture.ts) from the shipped MD4C.
//
//   bun scripts/md4c-tilde-oracle.ts [--md4c-dir=DIR] [--md4c-patch=FILE]
//
// Which MD4C: the copy bundled in react-native-enriched-markdown
// 1.2.0-nightly-20261014-766fc0e67, at cpp/md4c/{md4c.c,md4c.h} in the npm tarball of that version.
// The app's patch to that package (patches/react-native-enriched-markdown@1.2.0-nightly-20261014-766fc0e67.patch)
// touches cpp/md4c/md4c.c in two places: the permissive-autolink
// scan (continuous URL-tail scanning with a horizon, single-component hosts for scheme URLs,
// port handling, trailing-punctuation trimming) and list-item blank-line handling
// (consecutive_blank_lines in place of last_list_item_starts_with_two_blank_lines, with
// li_block_byte_end/li_has_content on containers). This script applies that patch's md4c.c
// hunks to a copy of the pristine npm md4c.c before compiling, so the oracle is the exact
// shipped parser; pass --md4c-patch=FILE (or $MD4C_TILDE_PATCH) with the patch file. Without it
// the unpatched md4c.c is used with a warning (the battery's cases so far do not touch the
// patched paths, but that is not a substitute). Do not point --md4c-dir at an already-patched
// copy: with a patch given the hunks fail loudly there, rather than silently using a partially
// patched parser.
// Default --md4c-dir search: $MD4C_TILDE_DIR, then this package's node_modules (an installed copy
// there is already patched, so the pristine tarball above is the supported input).
// Compiles scripts/md4c-tilde-probe.c with cc against that md4c.c and runs each fixture
// input (or its md4cInput, for HTML cases whose normalized form the probe cannot compute)
// through it with Hoorse's flags: NOHTMLSPANS | SPOILERS | TABLES | STRIKETHROUGH | TASKLISTS
// (isGFM, flavor "github") | HARD_SOFT_BREAKS | ADMONITIONS | PERMISSIVEAUTOLINKS (the library
// default Hoorse never overrides), subscripts off. Entry `nsh`/`reason` fields are preserved.
import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const scriptDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(scriptDir, "..");
const fixturePath = join(repoRoot, "src/features/timeline/markdown/tilde-oracle.fixture.ts");

function md4cDir(): string {
  const arg = process.argv.find((a) => a.startsWith("--md4c-dir="))?.slice("--md4c-dir=".length);
  const candidates = [
    arg,
    process.env.MD4C_TILDE_DIR,
    join(repoRoot, "node_modules/react-native-enriched-markdown/cpp/md4c"),
  ].filter(Boolean);
  for (const dir of candidates) {
    if (existsSync(join(dir, "md4c.c")) && existsSync(join(dir, "md4c.h"))) return dir;
  }
  throw new Error(
    "md4c.c/md4c.h not found; pass --md4c-dir=DIR (see the header of this script for which package and version).",
  );
}

/** The md4c patch text from --md4c-patch / $MD4C_TILDE_PATCH, or null. */
function patchText(): string | null {
  const arg = process.argv
    .find((a) => a.startsWith("--md4c-patch="))
    ?.slice("--md4c-patch=".length);
  const explicit = arg || process.env.MD4C_TILDE_PATCH;
  if (explicit) {
    if (!existsSync(explicit)) throw new Error("--md4c-patch not found: " + explicit);
    return readFileSync(explicit, "utf8");
  }
  return null;
}

/** A temp copy of DIR's md4c.c with the shipped patch's md4c.c hunks applied (DIR is untouched). */
function patchedMd4cDir(dir: string): string {
  const text = patchText();
  if (!text) {
    console.warn(
      "warning: no Hoorse md4c patch found (pass --md4c-patch=FILE); using unpatched md4c.c",
    );
    return dir;
  }
  const start = text.indexOf("diff --git a/cpp/md4c/md4c.c");
  if (start < 0) throw new Error("md4c patch has no cpp/md4c/md4c.c hunks");
  const rest = text.slice(start);
  const next = rest.indexOf("\ndiff --git ", 1);
  const section = next < 0 ? rest : rest.slice(0, next + 1);
  const work = mkdtempSync(join(tmpdir(), "md4c-tilde-patched-"));
  const destDir = join(work, "cpp", "md4c");
  mkdirSync(destDir, { recursive: true });
  copyFileSync(join(dir, "md4c.c"), join(destDir, "md4c.c"));
  copyFileSync(join(dir, "md4c.h"), join(destDir, "md4c.h"));
  const patchFile = join(work, "md4c.patch");
  writeFileSync(patchFile, section);
  const applied = spawnSync("patch", ["-p1", "-i", patchFile], { cwd: work, encoding: "utf8" });
  if (applied.status !== 0) {
    throw new Error(
      "applying the md4c.c patch hunks failed (pass a pristine npm --md4c-dir):\n" +
        applied.stdout +
        applied.stderr,
    );
  }
  return destDir;
}

function compileProbe(dir: string): string {
  const work = mkdtempSync(join(tmpdir(), "md4c-tilde-oracle-"));
  const probeC = join(scriptDir, "md4c-tilde-probe.c");
  const build = spawnSync(
    "cc",
    ["-O1", "-I", dir, "-o", join(work, "probe"), probeC, join(dir, "md4c.c")],
    {
      cwd: work,
      encoding: "utf8",
    },
  );
  if (build.status !== 0) throw new Error("cc failed:\n" + build.stderr);
  return join(work, "probe");
}

// Decode numeric character references the way the library renders them (named ones stay verbatim;
// the battery has none). MD4C itself emits them as written.
function decodeNumeric(chunk: string): string {
  return chunk.replace(/&#(\d+);|&#x([0-9a-fA-F]+);/g, (_m, dec, hex) => {
    const cp = dec !== undefined ? Number(dec) : parseInt(hex, 16);
    return cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : _m;
  });
}

function unescapeChunk(raw: string): string {
  let out = "";
  for (let i = 0; i < raw.length; i += 1) {
    if (raw[i] === "\\" && raw[i + 1] === "n") {
      out += "\n";
      i += 1;
    } else if (raw[i] === "\\" && raw[i + 1] === "\\") {
      out += "\\";
      i += 1;
    } else if (raw[i] === "\\" && raw.startsWith("u007c", i + 1)) {
      out += "|";
      i += 5;
    } else out += raw[i];
  }
  return decodeNumeric(out);
}

// Offsets are code points into `visible`, matching the test's flatten.
function oracle(input: string, binary: string): { visible: string; struck: [number, number][] } {
  const run = spawnSync(binary, [], { input: Buffer.from(input, "utf8") });
  if (run.status !== 0) throw new Error("probe failed for " + JSON.stringify(input));
  const toks = run.stdout.toString("utf8").split("\n")[0];
  let visible = "";
  const struck: [number, number][] = [];
  let depth = 0;
  let openAt = -1;
  let pos = 0;
  const flush = () => {
    if (openAt >= 0 && pos > openAt) struck.push([openAt, pos]);
    openAt = -1;
  };
  let i = 0;
  while (i < toks.length) {
    if (toks.startsWith("[S+]", i)) {
      depth += 1;
      i += 4;
    } else if (toks.startsWith("[S-]", i)) {
      depth -= 1;
      i += 4;
    } else if (toks.startsWith("[BR]", i)) {
      if (depth === 0) flush();
      visible += "\n";
      pos += 1;
      i += 4;
    } else if (toks[i] === "[") {
      const j = toks.indexOf("]", i);
      const tag = toks.slice(i + 1, j);
      const block = /^B(\d+)$/.exec(tag) ?? /^\/(B\d+)$/.exec(tag);
      // Entered paragraph/heading/list-item/table-cell blocks separate the visible text.
      if (block && !tag.startsWith("/") && ["4", "6", "9", "14", "15"].includes(block[1])) {
        flush();
        visible += "\n";
        pos += 1;
      }
      i = j + 1;
    } else if (toks[i] === "|" && (toks[i + 1] === "0" || toks[i + 1] === "1")) {
      let j = i + 3;
      let chunk = "";
      while (j < toks.length && toks[j] !== "|" && toks[j] !== "[") {
        chunk += toks[j];
        j += 1;
      }
      const text = unescapeChunk(chunk);
      if (text.length) {
        if (depth > 0 && openAt < 0) openAt = pos;
        if (depth === 0) flush();
        visible += text;
        pos += [...text].length;
        if (depth === 0) openAt = -1;
      }
      i = j;
    } else i += 1;
  }
  flush();
  // Merge adjacent ranges (nested spans emit S-then-S+ at one point).
  const merged: [number, number][] = [];
  for (const range of struck) {
    const last = merged[merged.length - 1];
    if (last && range[0] <= last[1]) last[1] = Math.max(last[1], range[1]);
    else merged.push([...range]);
  }
  return { visible, struck: merged };
}

const HEADER = [
  "// The MD4C oracle for single-tilde strikethrough: each case's input, what it becomes before",
  "// MD4C reads it (`md4cInput`, only where HTML normalization changes it), and MD4C's own result",
  "// (`md4c`: visible text and struck ranges, code-point offsets) under Hoorse's exact flags.",
  "// The `md4c` fields are generated by scripts/md4c-tilde-oracle.ts (which MD4C, which flags,",
  "// and how to fetch it are documented there); `nsh` overrides, where present, are the expected",
  "// NSH rendering instead, each with its reason — the allowed differences. The comparing test is",
  "// tilde-oracle.test.ts beside this file.",
  "",
].join("\n");

// Invisible/format code points are written as escapes in the fixture, so a case like
// "x\\u2028~a~ y" stays readable (and survives editors) instead of hiding a literal separator.
const INVISIBLE_ESCAPES: [number, string][] = [
  [0x00a0, "\\u00a0"],
  [0x0301, "\\u0301"],
  [0x200b, "\\u200b"],
  [0x200d, "\\u200d"],
  [0x2028, "\\u2028"],
  [0x2029, "\\u2029"],
  [0x20e3, "\\u20e3"],
  [0xfe0f, "\\ufe0f"],
  [0xfeff, "\\ufeff"],
];
function escapeInvisibles(text: string): string {
  let out = text;
  for (const [cp, esc] of INVISIBLE_ESCAPES) out = out.replaceAll(String.fromCodePoint(cp), esc);
  return out;
}

/** One case per line (two where an `nsh` override or `md4cInput` follows), ranges inline: the fixture stays reviewable. */
function compact(json: string): string {
  return json
    .replace(/\[\s*(-?\d+),\s*(-?\d+)\s*\]/g, "[$1, $2]")
    .replace(/\[\s*((?:\[[^\[\]]*\],?\s*)+)\]/g, (_, inner: string) => "[" + inner.replace(/\s*\n\s*/g, " ").trim() + "]")
    .replace(/\{\n  ("input": "[^\n]*"),\n  "md4c": \{\n   ("visible": "[^\n]*"),\n   ("struck": \[[^\n]*\])\n  \}\n \}/g, '{ $1, "md4c": { $2, $3 } }')
    .replace(/"md4c": \{\n   ("visible": "[^\n]*"),\n   ("struck": \[[^\n]*\])\n  \}/g, '"md4c": { $1, $2 }');
}

async function main() {
  const binary = compileProbe(patchedMd4cDir(md4cDir()));
  const mod = await import(fixturePath);
  const cases = mod.TILDE_ORACLE_CASES;
  for (const entry of cases) entry.md4c = oracle(entry.md4cInput ?? entry.input, binary);
  const body =
    HEADER +
    "export interface OracleCase {\n" +
    "  input: string;\n" +
    "  md4cInput?: string;\n" +
    "  md4c: { visible: string; struck: [number, number][] };\n" +
    "  nsh?: { visible: string; struck: [number, number][]; reason: string };\n" +
    "}\n\n" +
    "export const TILDE_ORACLE_CASES: OracleCase[] = " +
    escapeInvisibles(compact(JSON.stringify(cases, null, 1))) +
    ";\n";
  writeFileSync(fixturePath, body);
  console.log("wrote " + cases.length + " cases to " + fixturePath);
}

await main();
