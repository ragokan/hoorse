// The patch preparation DiffView needs: its parser is strict (a hunk header's counts must match its
// lines, and a count-less @@ heading rejects the whole patch), where the app's own parseUnifiedDiff is
// tolerant. preparePatchForDiffView recounts and synthesises headers and leaves everything else as
// written; diffLinesToTexts rebuilds the two texts from parsed lines for the fallback path.
//   nsh test src/features/timeline/logic/diff.test.ts
import { expect, test } from "nsh/test";
import { DiffView } from "nsh/base";
import type { ToolCallDetail } from "../../../core/index";
import { binarySectionsOf, countEditLines, diffLinesSize, diffLinesToTexts, diffTextsSize, hasOnlyBlankHunkHeader, isDiffPreviewTooLarge, parseUnifiedDiff, patchAsTexts, prepareDiffText, preparePatchForDiffView } from "./diff";

test("a valid patch passes through unchanged", () => {
  const patch = [
    "diff --git a/src/a.ts b/src/a.ts",
    "--- a/src/a.ts",
    "+++ b/src/a.ts",
    "@@ -1,3 +1,4 @@ export function backoff(attempt: number): number {",
    " export function backoff(attempt: number): number {",
    "-  return Math.min(30_000, 2 ** attempt * 100);",
    "+  const base = Math.min(30_000, 2 ** attempt * 100);",
    "+  return Math.round(Math.random() * base);",
    " }",
    "",
  ].join("\n");
  expect(preparePatchForDiffView(patch)).toBe(patch);
});

test("wrong hunk counts are recounted (the fixture permission patch)", () => {
  const patch = "--- a/src/dispatch/backoff.ts\n+++ b/src/dispatch/backoff.ts\n@@ -1,6 +1,9 @@\n export function backoff(attempt: number): number {\n-  return Math.min(30_000, 2 ** attempt * 100);\n+  const base = Math.min(30_000, 2 ** attempt * 100);\n+  // Full jitter keeps retries from synchronizing.\n+  return Math.round(Math.random() * base);\n }\n";
  expect(preparePatchForDiffView(patch)).toBe(
    "--- a/src/dispatch/backoff.ts\n+++ b/src/dispatch/backoff.ts\n@@ -1,3 +1,5 @@\n export function backoff(attempt: number): number {\n-  return Math.min(30_000, 2 ** attempt * 100);\n+  const base = Math.min(30_000, 2 ** attempt * 100);\n+  // Full jitter keeps retries from synchronizing.\n+  return Math.round(Math.random() * base);\n }\n",
  );
});

test("a count-less @@ heading (apply-patch style) gains counts and sequential starts", () => {
  const patch = [
    "--- a/src/x.ts",
    "+++ b/src/x.ts",
    "@@ export function backoff(attempt: number): number {",
    " one",
    "-old",
    "+new",
    " }",
    "@@ second heading",
    " only",
    "",
  ].join("\n");
  expect(preparePatchForDiffView(patch)).toBe(
    [
      "--- a/src/x.ts",
      "+++ b/src/x.ts",
      "@@ -1,3 +1,3 @@ export function backoff(attempt: number): number {",
      " one",
      "-old",
      "+new",
      " }",
      "@@ -4,1 +4,1 @@ second heading",
      " only",
      "",
    ].join("\n"),
  );
});

test("starts continue from a parsed hunk and reset at the next file", () => {
  const patch = [
    "diff --git a/src/a.ts b/src/a.ts",
    "--- a/src/a.ts",
    "+++ b/src/a.ts",
    "@@ -42,2 +42,2 @@ fn",
    "-a",
    "+b",
    "@@ -50,1 +50,1 @@ other",
    " ctx",
    "diff --git a/src/b.ts b/src/b.ts",
    "--- a/src/b.ts",
    "+++ b/src/b.ts",
    "@@ heading in b",
    "-x",
    "+y",
    "",
  ].join("\n");
  const prepared = preparePatchForDiffView(patch)!;
  expect(prepared).toContain("@@ -42,1 +42,1 @@ fn");
  expect(prepared).toContain("@@ -50,1 +50,1 @@ other");
  // The second file's synthesised hunk starts again at its first line.
  expect(prepared).toContain("@@ -1,1 +1,1 @@ heading in b");
});

test("a short-form header gains its count, and \\ No newline is neither counted nor lost", () => {
  const patch = ["--- a/src/x.ts", "+++ b/src/x.ts", "@@ -5 +5,2 @@", " one", "-old", "\\ No newline at end of file", "+new", ""].join("\n");
  expect(preparePatchForDiffView(patch)).toBe(
    ["--- a/src/x.ts", "+++ b/src/x.ts", "@@ -5,2 +5,2 @@", " one", "-old", "\\ No newline at end of file", "+new", ""].join("\n"),
  );
});

test("a patch with no hunks has no prepared form", () => {
  expect(preparePatchForDiffView("just some text\nmore text\n")).toBeUndefined();
  expect(preparePatchForDiffView("")).toBeUndefined();
});

test("diffLinesToTexts rebuilds both sides, headers dropped", () => {
  const lines = parseUnifiedDiff("--- a/x.ts\n+++ b/x.ts\n@@ -1,3 +1,3 @@ fn\n ctx\n-old\n+new\n");
  expect(diffLinesToTexts(lines)).toEqual({ oldText: "ctx\nold\n", newText: "ctx\nnew\n" });
});

test("p1: a hunk whose declared counts are too small keeps every body line", () => {
  const patch = [
    "--- a/src/x.ts",
    "+++ b/src/x.ts",
    "@@ -1,0 +1,0 @@ fn",
    " one",
    "-old",
    "+new",
    " }",
    "",
  ].join("\n");
  expect(preparePatchForDiffView(patch)).toBe(
    ["--- a/src/x.ts", "+++ b/src/x.ts", "@@ -1,3 +1,3 @@ fn", " one", "-old", "+new", " }", ""].join("\n"),
  );
});

test("p3: a plain multi-file patch keeps the next file's ---/+++ as its header", () => {
  const patch = [
    "--- src/a.ts",
    "+++ src/a.ts",
    "@@ -1,9 +1,9 @@",
    "-a1",
    "+a2",
    "--- src/b.ts",
    "+++ src/b.ts",
    "@@ -5,9 +5,9 @@",
    "-b1",
    "+b2",
    "",
  ].join("\n");
  const prepared = preparePatchForDiffView(patch)!;
  // The first hunk ends at the next file: its recount stops at its own two lines, and the ---/+++ pair
  // that follows is the next file's header, not added and deleted text inside the first hunk.
  expect(prepared).toContain("@@ -1,1 +1,1 @@\n-a1\n+a2\n--- src/b.ts");
  expect(prepared).toContain("--- src/b.ts\n+++ src/b.ts\n@@ -5,1 +5,1 @@");
  expect(prepared).not.toContain("\n-- src/b.ts\n");
  expect(prepared).not.toContain("\n++ src/b.ts\n");
});

test("p5: hunk lines with no marker are context, prefixed for the native parser", () => {
  const patch = ["--- a/src/x.ts", "+++ b/src/x.ts", "@@ -1,2 +1,2 @@", "plain context", "-old", "+new", ""].join("\n");
  expect(preparePatchForDiffView(patch)).toBe(
    ["--- a/src/x.ts", "+++ b/src/x.ts", "@@ -1,2 +1,2 @@", " plain context", "-old", "+new", ""].join("\n"),
  );
});

// ---- Seeded fuzz: the prepared patch, read back by a port of nsh-base's patch parser, must show the
// same lines (same kinds, same text) as the app's own tolerant parser shows for the generated patch.
// Deterministic: one LCG stream, fixed seed, every mode generated in rotation. The parser port is
// nsh-base src/diff/patch.rs reduced to hunk lines (counts enforced, so a bad recount fails).

type PlRow = { k: "ctx" | "add" | "del" | "nonl"; t: string };

function nshHunkHeader(line: string): { oc: number; nc: number } {
  if (!line.startsWith("@@ ")) throw new Error("malformed header");
  const body = line.slice(3);
  const end = body.indexOf(" @@");
  if (end < 0) throw new Error("malformed header");
  const ranges = body.slice(0, end).split(/\s+/).filter(Boolean);
  if (ranges.length !== 2) throw new Error("malformed header");
  const range = (t: string, p: string) => {
    if (!t.startsWith(p)) throw new Error("malformed header");
    const [s, c = "1"] = t.slice(1).split(/,(.*)/s);
    if (!/^\d+$/.test(s!) || !/^\d+$/.test(c)) throw new Error("malformed header");
    return Number(c);
  };
  return { oc: range(ranges[0]!, "-"), nc: range(ranges[1]!, "+") };
}

function nshParseRows(text: string): PlRow[] {
  const lines = text.split("\n");
  if (text.endsWith("\n")) lines.pop();
  const rows: PlRow[] = [];
  let git = false;
  let files = 0;
  let hunksInFile = 0;
  let i = 0;
  const stripCr = (s: string) => (s.endsWith("\r") ? s.slice(0, -1) : s);
  const ext = (line: string) =>
    /^(new file mode |deleted file mode |old mode |new mode |rename from |rename to |copy from |copy to |similarity index )/.test(line) ||
    line.startsWith("Binary files ") ||
    line === "GIT binary patch";
  while (i < lines.length) {
    const line = stripCr(lines[i]!);
    if (line.startsWith("diff --git ")) {
      git = true;
      files++;
      hunksInFile = 0;
    } else if (git && files > 0 && hunksInFile === 0 && ext(line)) {
      // file header line
    } else if (line.startsWith("--- ") && (lines[i + 1] ?? "").startsWith("+++ ")) {
      if (hunksInFile > 0 || !git) {
        git = false;
        files++;
        hunksInFile = 0;
      }
      i += 1;
    } else if (line.startsWith("@@ ")) {
      if (files === 0) files++;
      const h = nshHunkHeader(line);
      let oldLeft = h.oc;
      let newLeft = h.nc;
      while (i + 1 < lines.length) {
        const next = lines[i + 1]!;
        if (oldLeft === 0 && newLeft === 0 && !next.startsWith("\\")) break;
        const c = next.slice(1);
        let p: PlRow;
        if (next.startsWith("\\")) p = { k: "nonl", t: "" };
        else if (next.startsWith("+")) p = { k: "add", t: c };
        else if (next.startsWith("-")) p = { k: "del", t: c };
        else if (next.startsWith(" ")) p = { k: "ctx", t: c };
        else if (next === "") p = { k: "ctx", t: "" };
        else if (next === "\r") p = { k: "ctx", t: next };
        else throw new Error("unexpected " + JSON.stringify(next));
        const o = p.k === "ctx" || p.k === "del" ? 1 : 0;
        const n = p.k === "ctx" || p.k === "add" ? 1 : 0;
        if (o > oldLeft || n > newLeft) throw new Error("more lines than its header counts");
        oldLeft -= o;
        newLeft -= n;
        if (p.k !== "nonl") rows.push(p);
        i += 1;
      }
      if (oldLeft > 0 || newLeft > 0) throw new Error("hunk ends early");
      hunksInFile++;
    }
    i += 1;
  }
  return rows;
}

type FuzzMode = "exact" | "large" | "small" | "countless" | "short" | "garbage" | "unprefixed";
const FUZZ_MODES: FuzzMode[] = ["exact", "large", "small", "countless", "short", "garbage", "unprefixed"];
const FUZZ_TEXTS = ["alpha", "", "  indent", "}", "return 1;", "tab\there", "const a = 1;", "- item", "+ item", "// -- note"];

function* fuzzCases() {
  let seed = 20261210;
  const rnd = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 2 ** 32;
  };
  const pick = <T,>(a: readonly T[]) => a[Math.floor(rnd() * a.length)]!;
  const gen = (mode: FuzzMode): string => {
    const files = 1 + (rnd() < 0.3 ? 1 + Math.floor(rnd() * 2) : 0);
    const style = pick(["git", "index", "plain", "bare"] as const);
    const blank = rnd() < 0.2;
    const nonl = rnd() < 0.25;
    const out: string[] = [];
    for (let f = 0; f < files; f++) {
      const name = "src/f" + f + ".ts";
      if (style === "git") out.push("diff --git a/" + name + " b/" + name, "index 111..222 100644", "--- a/" + name, "+++ b/" + name);
      else if (style === "index") out.push("Index: " + name, "===================================================================", "--- " + name, "+++ " + name);
      else if (style === "plain") out.push("--- " + name, "+++ " + name);
      else if (f > 0) out.push("");
      const hunks = 1 + Math.floor(rnd() * 3);
      let start = 1 + Math.floor(rnd() * 40);
      for (let h = 0; h < hunks; h++) {
        const body: string[] = [];
        let oc = 0;
        let nc = 0;
        const n = Math.floor(rnd() * 7);
        for (let l = 0; l < n; l++) {
          const kind = pick(["ctx", "ctx", "add", "del"] as const);
          const text = pick(FUZZ_TEXTS);
          if (kind === "ctx") {
            body.push(mode === "unprefixed" ? text : blank && text === "" ? "" : " " + text);
            oc++;
            nc++;
          } else if (kind === "add") {
            body.push("+" + text);
            nc++;
          } else {
            body.push("-" + text);
            oc++;
          }
          if (nonl && rnd() < 0.15) body.push("\\ No newline at end of file");
        }
        let oh = oc;
        let nh = nc;
        if (mode === "large") {
          oh += 1 + Math.floor(rnd() * 3);
          nh += 1 + Math.floor(rnd() * 3);
        }
        if (mode === "small") {
          oh = Math.max(0, oc - 1 - Math.floor(rnd() * 2));
          nh = Math.max(0, nc - 1 - Math.floor(rnd() * 2));
        }
        const fn = rnd() < 0.5 ? " function" + h : "";
        let header: string;
        if (mode === "countless") header = "@@" + (fn || " heading");
        else if (mode === "short") header = "@@ -" + start + (oh === 1 ? "" : "," + oh) + " +" + start + (nh === 1 ? "" : "," + nh) + " @@" + fn;
        else if (mode === "garbage") header = "@@ -x +y @@" + fn;
        else header = "@@ -" + start + "," + oh + " +" + start + "," + nh + " @@" + fn;
        out.push(header, ...body);
        start += oc + 5;
      }
    }
    let patch = out.join("\n");
    if (rnd() < 0.8) patch += "\n";
    if (rnd() < 0.15) patch = patch.replace(/\n/g, "\r\n");
    return patch;
  };
  const perMode = 3000;
  for (let i = 0; i < perMode * FUZZ_MODES.length; i++) {
    const mode = FUZZ_MODES[i % FUZZ_MODES.length]!;
    yield gen(mode);
  }
}

/** The rows the old TSX viewer showed for a patch: its parsed lines minus headers and the phantom final line. */
function oldViewerRows(patch: string): PlRow[] {
  const rows: PlRow[] = [];
  const parsed = parseUnifiedDiff(patch);
  parsed.forEach((l, idx) => {
    if (l.type === "header") return;
    if (l.type === "context" && l.content === "" && idx === parsed.length - 1) return;
    const code = l.type === "context" ? (l.content.startsWith(" ") ? l.content.slice(1) : l.content) : l.content.slice(1);
    rows.push({ k: l.type === "add" ? "add" : l.type === "remove" ? "del" : "ctx", t: code });
  });
  return rows;
}

test("fuzz (seeded, 3000 per mode): the prepared patch parses to the old viewer's lines", async () => {
  let checked = 0;
  for (const patch of fuzzCases()) {
    const prepared = preparePatchForDiffView(patch);
    expect(prepared).not.toBeUndefined();
    const got = nshParseRows(prepared!);
    const want = oldViewerRows(patch);
    expect(got).toEqual(want);
    // Yield to the runner between batches so each stays within QuickJS's per-turn budget.
    checked++;
    if (checked % 700 === 0) await new Promise<void>((resolve) => setTimeout(resolve, 0));
  }
});

test("prepareDiffText closes the last line and normalises CRLF", () => {
  expect(prepareDiffText("a\nb")).toBe("a\nb\n");
  // Always one more break: DiffView's line splitting drops a final empty line, so a text already
  // ending in a break needs a second for its trailing blank line to exist (final-newline parity).
  expect(prepareDiffText("a\nb\n")).toBe("a\nb\n\n");
  expect(prepareDiffText("")).toBe("");
  expect(prepareDiffText("a\r\nb\r\n")).toBe("a\nb\n\n");
  expect(prepareDiffText("a\r\nb")).toBe("a\nb\n");
  // e1: a last line gaining a following line changes only by the addition.
  expect(prepareDiffText("a\nb\nc")).toBe("a\nb\nc\n");
  // An LF-to-CRLF-only edit prepares to identical texts (no change), as the old split-on-newline diff saw it.
  expect(prepareDiffText("a\r\nb\r\n")).toBe(prepareDiffText("a\nb\n"));
});

test("binary: prepared patches drop binary sections; their lines are collected", () => {
  const mixed = [
    "diff --git a/assets/chart.bin b/assets/chart.bin",
    "index 1111111..2222222 100644",
    "Binary files a/assets/chart.bin and b/assets/chart.bin differ",
    "diff --git a/src/b.ts b/src/b.ts",
    "--- a/src/b.ts",
    "+++ b/src/b.ts",
    "@@ -1,1 +1,1 @@",
    "-const b = 1;",
    "+const b = 2;",
    "",
  ].join("\n");
  const prepared = preparePatchForDiffView(mixed)!;
  expect(prepared).not.toContain("Binary files");
  expect(prepared).not.toContain("chart.bin");
  expect(prepared).toContain("@@ -1,1 +1,1 @@\n-const b = 1;\n+const b = 2;");
  expect(binarySectionsOf(mixed)).toEqual({
    lines: ["Binary files a/assets/chart.bin and b/assets/chart.bin differ"],
    afterHunk: false,
  });
  // Binary only: nothing left to prepare.
  expect(preparePatchForDiffView(BINARY_ONLY)).toBeUndefined();
  expect(binarySectionsOf(BINARY_ONLY).lines).toEqual(["Binary files a/assets/chart.bin and b/assets/chart.bin differ"]);
});

const BINARY_ONLY = [
  "diff --git a/assets/chart.bin b/assets/chart.bin",
  "index 1111111..2222222 100644",
  "Binary files a/assets/chart.bin and b/assets/chart.bin differ",
  "",
].join("\n");

test("binary: a GIT binary patch section becomes its differ line", () => {
  const patch = [
    "diff --git a/assets/chart.bin b/assets/chart.bin",
    "index 1111111..2222222 100644",
    "GIT binary patch",
    "literal 4",
    "KcmZQzU|?7w;#`yK",
    "",
    "literal 0",
    "HcmV?d00001",
    "",
  ].join("\n");
  expect(preparePatchForDiffView(patch)).toBeUndefined();
  expect(binarySectionsOf(patch).lines).toEqual(["Binary files a/assets/chart.bin and b/assets/chart.bin differ"]);
});

test("two-text parity: prepared texts diff (by DiffView) to the rows the old split-on-newline viewer drew", () => {
  // DiffView's editor splits a text the way Rust's lines() does: no line for a final break, trailing carriage
  // returns stripped. The old viewer split on "\n", keeping a final empty line when the text ends with a break.
  // Prepared texts must land on the same lines: the counts are that viewer's.
  const counts = (oldText: string, newText: string) => {
    const { added, deleted } = DiffView.stats(prepareDiffText(oldText), prepareDiffText(newText));
    return [added, deleted];
  };
  const cases: [string, string, number, number][] = [
    ["a\nb", "a\nb\nc", 1, 0], // e1: last line gains a following line
    ["a\r\nb\r\n", "a\nb\n", 0, 0], // CRLF-only
    ["x", "x\n", 1, 0], // final newline added
    ["x\n", "x", 0, 1], // final newline removed
    ["a\nb", "a\nb\n\n", 2, 0], // trailing blank lines added
    ["", "x", 1, 0], // empty old
    ["", "x\n", 2, 0], // empty old, newline-terminated new
    ["x", "", 0, 1], // empty new
    ["x\n", "", 0, 2], // empty new, terminated old
    ["a\nb\n", "a\nb\n", 0, 0], // unchanged, trailing blank row
    ["", "", 0, 0],
    ["\n", "\n\n", 1, 0],
    ["a\n\nb", "a\n\nc", 1, 1],
    ["a\nb\n\n", "a\nb\n", 0, 1], // trailing blank line removed
  ];
  for (const [oldText, newText, added, deleted] of cases) expect([oldText, newText, ...counts(oldText, newText)]).toEqual([oldText, newText, added, deleted]);
});

test("binary: a GIT binary patch with spaced or quoted paths still gets its differ line", () => {
  const spaced = [
    "diff --git a/my img.png b/my img.png",
    "index 1111111..2222222 100644",
    "GIT binary patch",
    "literal 15",
    "Wcmeb`a>*>Gy!XHD>$P$B2^0V!;1ox",
    "",
    "diff --git a/src/b.ts b/src/b.ts",
    "--- a/src/b.ts",
    "+++ b/src/b.ts",
    "@@ -1,1 +1,1 @@",
    "-bx",
    "+by",
    "",
  ].join("\n");
  expect(binarySectionsOf(spaced).lines).toEqual(["Binary files a/my img.png and b/my img.png differ"]);
  expect(preparePatchForDiffView(spaced)).not.toContain("GIT binary patch");
  const quoted = spaced.replace("diff --git a/my img.png b/my img.png", 'diff --git "a/my img.png" "b/my img.png"');
  expect(binarySectionsOf(quoted).lines).toEqual(["Binary files a/my img.png and b/my img.png differ"]);
  const octal = spaced.replace("diff --git a/my img.png b/my img.png", 'diff --git "a/caf\\303\\251.png" "b/caf\\303\\251.png"');
  expect(binarySectionsOf(octal).lines).toEqual(["Binary files a/caf\u00e9.png and b/caf\u00e9.png differ"]);
});

test("binary: the paths git quotes decode their escapes (UTF-8 bytes of one to four, tab, newline, quote, backslash); an unprefixed header keeps its paths", () => {
  const differ = (header: string) =>
    binarySectionsOf([header, "index 1111111..2222222 100644", "GIT binary patch", "literal 4", "KcmZQzU|?7w;#`yK", ""].join("\n")).lines;
  const quoted = (escaped: string) => differ(`diff --git "a/${escaped}" "b/${escaped}"`);
  const named = (name: string) => [`Binary files a/${name} and b/${name} differ`];
  expect(quoted("caf\\303\\251.png")).toEqual(named("caf\u00e9.png"));
  expect(quoted("\\302\\200.png")).toEqual(named("\u0080.png"));
  expect(quoted("\\337\\277.png")).toEqual(named("\u07ff.png"));
  expect(quoted("\\340\\240\\200.png")).toEqual(named("\u0800.png"));
  expect(quoted("\\342\\202\\254.png")).toEqual(named("\u20ac.png"));
  expect(quoted("\\357\\277\\277.png")).toEqual(named("\uffff.png"));
  expect(quoted("\\360\\237\\230\\200.png")).toEqual(named("\u{1f600}.png"));
  expect(quoted("\\361\\200\\200\\200.png")).toEqual(named("\u{40000}.png"));
  expect(quoted("\\364\\200\\200\\200.png")).toEqual(named("\u{100000}.png"));
  expect(quoted("x\\ty\\nz.png")).toEqual(named("x\ty\nz.png"));
  expect(quoted('q\\"uo\\\\te.png')).toEqual(named('q"uo\\te.png'));
  expect(differ("diff --git x.bin y.bin")).toEqual(["Binary files x.bin and y.bin differ"]);
});

test("binary: a non-git Binary line after a hunk ends the hunk (not a context row, not duplicated)", () => {
  const patch = ["@@ -1,1 +1,1 @@", "-ax", "+ay", "Binary files img.bin and img2.bin differ", "@@ -1,1 +1,1 @@", "-bx", "+by", ""].join("\n");
  const prepared = preparePatchForDiffView(patch)!;
  expect(prepared).toContain("@@ -1,1 +1,1 @@\n-ax\n+ay\n@@ -1,1 +1,1 @@\n-bx\n+by");
  expect(prepared).not.toContain("Binary files");
  expect(binarySectionsOf(patch)).toEqual({ lines: ["Binary files img.bin and img2.bin differ"], afterHunk: true });
});

test("a small edit is previewed; one past the row or character limit is too large", () => {
  const counts = (oldText: string, newText: string) => countEditLines({ type: "edit", filePath: "a.ts", oldString: oldText, newString: newText });
  const size = (oldText: string, newText: string) => diffTextsSize(oldText, newText, counts(oldText, newText));
  const small = ["const a = 1;\nconst b = 2;\nconst c = 3;\n", "const a = 10;\nconst b = 20;\nconst c = 30;\n"] as const;
  // Rows are the old lines (the final break's empty one too) and the added ones, as the old viewer's.
  expect(size(...small)).toMatchObject({ rows: 7 });
  expect(isDiffPreviewTooLarge(size(...small))).toBe(false);
  const rowsBefore = Array.from({ length: 501 }, (_, i) => `line ${i} before`).join("\n");
  const rowsAfter = Array.from({ length: 501 }, (_, i) => `line ${i} after`).join("\n");
  expect(isDiffPreviewTooLarge(size(rowsBefore, rowsAfter))).toBe(true);
  expect(isDiffPreviewTooLarge(size("alpha ".repeat(30_000), "beta ".repeat(30_000)))).toBe(true);
  // An edit of many lines with few changed is previewed by its drawn rows, not by every line removed and added.
  const many = Array.from({ length: 700 }, (_, i) => `entry ${i}`).join("\n");
  expect(isDiffPreviewTooLarge(size(many, many.replace("entry 5\n", "entry five\n")))).toBe(false);
  // Past 500 changed lines the rows are both texts' (as when the old diff gave up): 700 lines with 261 changed stay too
  // large, though DiffView would draw only 962 rows.
  const changed = many.split("\n").map((line, i) => (i % 8 < 3 && i < 694 ? `${line} queued` : line)).join("\n");
  expect(counts(many, changed)).toEqual({ additions: 261, deletions: 261 });
  expect(size(many, changed)).toMatchObject({ rows: 1400 });
  expect(isDiffPreviewTooLarge(size(many, changed))).toBe(true);
});

test("parsed lines' size: a No-newline marker is no row; the label is the lines' texts", () => {
  const lines = parseUnifiedDiff("@@ -1 +1 @@\n-a\n\\ No newline at end of file\n+b");
  expect(diffLinesSize(lines)).toMatchObject({ rows: 3, label: "@@ -1 +1 @@ -a \\ No newline at end of file +b" });
});

// countEditLines: an edit's counts are the lines its diff view draws, counted once per key.
type Edit = Extract<ToolCallDetail, { type: "edit" }>;
const edit = (fields: Partial<Edit>): Edit => ({ type: "edit", filePath: "src/a.ts", ...fields });
const countOf = (detail: Edit) => countEditLines(detail);
const BACKOFF_PATCH = [
  "--- a/src/dispatch/backoff.ts",
  "+++ b/src/dispatch/backoff.ts",
  "@@ -1,3 +1,4 @@",
  " export function backoff(attempt: number): number {",
  "-  return Math.min(30_000, 2 ** attempt * 100);",
  "+  const base = Math.min(30_000, 2 ** attempt * 100);",
  "+  return Math.round(Math.random() * base);",
  " }",
  "",
].join("\n");

test("a patch counts its added and removed lines over every file, headers excluded", () => {
  expect(countOf(edit({ unifiedDiff: BACKOFF_PATCH }))).toEqual({ additions: 2, deletions: 1 });
  const twoFiles = [
    "diff --git a/src/a.ts b/src/a.ts",
    "index 1111111..2222222 100644",
    "--- a/src/a.ts",
    "+++ b/src/a.ts",
    "@@ -1 +1,2 @@",
    " x",
    "+y",
    "diff --git a/src/b.ts b/src/b.ts",
    "--- a/src/b.ts",
    "+++ b/src/b.ts",
    "@@ -1,2 +1 @@",
    "-p",
    "-q",
    "+r",
  ].join("\n");
  expect(countOf(edit({ unifiedDiff: twoFiles }))).toEqual({ additions: 2, deletions: 2 });
});

test("two texts count the lines DiffView draws, past 500 edits too; no changed line means no counts", () => {
  expect(countOf(edit({ oldString: "a\nb", newString: "a\nb\nc" }))).toEqual({ additions: 1, deletions: 0 });
  expect(countOf(edit({ oldString: "x\ny", newString: "x\nz\nw" }))).toEqual({ additions: 2, deletions: 1 });
  expect(countOf(edit({ oldString: "a\nb\nc", newString: "" }))).toEqual({ additions: 0, deletions: 3 });
  const old600 = Array.from({ length: 600 }, (_, index) => `old ${index}`).join("\n");
  const new600 = Array.from({ length: 600 }, (_, index) => `new ${index}`).join("\n");
  expect(countOf(edit({ oldString: old600, newString: new600 }))).toEqual({ additions: 600, deletions: 600 });
  expect(countOf(edit({ oldString: "same", newString: "same" }))).toBeUndefined();
  // Every other line of 1,200 changed: 600 each way (the Myers port gave up past 500 edits: +1200 −1200).
  const rows = (mark: string) => Array.from({ length: 1200 }, (_, index) => (index % 2 ? `${mark} ${index}` : `row ${index}`)).join("\n");
  expect(countOf(edit({ oldString: rows("row"), newString: rows("ROW") }))).toEqual({ additions: 600, deletions: 600 });
});

test("binary and data-less edits have no counts, not +0 -0, and a non-edit has none", () => {
  const binary = [
    "diff --git a/assets/chart.bin b/assets/chart.bin",
    "index 1111111..2222222 100644",
    "Binary files a/assets/chart.bin and b/assets/chart.bin differ",
  ].join("\n");
  expect(countOf(edit({ filePath: "assets/chart.bin", unifiedDiff: binary }))).toBeUndefined();
  expect(countOf(edit({}))).toBeUndefined();
  expect(countEditLines({ type: "unknown", input: null, output: null })).toBeUndefined();
});

test("an edit is counted once: a later read returns the same counts", () => {
  const detail = edit({ unifiedDiff: BACKOFF_PATCH });
  const first = countOf(detail);
  expect(first).toEqual({ additions: 2, deletions: 1 });
  expect(countOf(detail)).toBe(first);
});

test("hasOnlyBlankHunkHeader: one hunk with no heading, nothing else (a heading, a second hunk or file keep NSH's rows)", () => {
  const blank = ["--- a/x.ts", "+++ b/x.ts", "@@ -1,3 +1,4 @@", " a", "-b", "+c", "+d", " e", ""].join("\n");
  expect(hasOnlyBlankHunkHeader(parseUnifiedDiff(blank))).toBe(true);
  expect(hasOnlyBlankHunkHeader(parseUnifiedDiff(blank + "\\ No newline at end of file\n"))).toBe(true);
  expect(hasOnlyBlankHunkHeader(parseUnifiedDiff(blank.replace("@@ -1,3 +1,4 @@", "@@ -1,3 +1,4 @@ function go() {")))).toBe(false);
  expect(hasOnlyBlankHunkHeader(parseUnifiedDiff([blank, "@@ -9,1 +10,1 @@", "-f", "+g", ""].join("\n")))).toBe(false);
  expect(hasOnlyBlankHunkHeader(parseUnifiedDiff(["diff --git a/x b/x", "--- a/x", "+++ b/x", "@@ -1 +1 @@", "-a", "+b", "diff --git a/y b/y", "--- a/y", "+++ b/y", "@@ -1 +1 @@", "-c", "+d", ""].join("\n")))).toBe(false);
  expect(hasOnlyBlankHunkHeader(parseUnifiedDiff(""))).toBe(false);
});

test("patchAsTexts: rows without the header or the blank last line; a final newline kept as the patch says", () => {
  const texts = (patch: string) => {
    const { oldText, newText } = patchAsTexts(parseUnifiedDiff(patch));
    return [oldText, newText];
  };
  // An ordinary patch: both sides end alike, as before.
  expect(texts(["@@ -1,2 +1,2 @@", " a", "-b", "+c", ""].join("\n"))).toEqual(["a\nb", "a\nc"]);
  expect(patchAsTexts(parseUnifiedDiff(["@@ -1,2 +1,2 @@", " a", "-b", "+c", ""].join("\n"))).rows.map((row) => row.type)).toEqual(["context", "remove", "add"]);
  // Only the final newline changes: the marker after the - line (the old side bare) or the + line (the new side bare)
  // leaves the other side its break, so the two texts differ by it.
  expect(texts(["@@ -1,1 +1,1 @@", "-x", "\\ No newline at end of file", "+x", ""].join("\n"))).toEqual(["x", "x\n"]);
  expect(texts(["@@ -1,1 +1,1 @@", "-x", "+x", "\\ No newline at end of file", ""].join("\n"))).toEqual(["x\n", "x"]);
  // Both sides bare, or the marker after a context line (both): no side gains a break.
  expect(texts(["@@ -1,2 +1,2 @@", "-a", "\\ No newline at end of file", "+b", "\\ No newline at end of file", ""].join("\n"))).toEqual(["a", "b"]);
  expect(texts(["@@ -1,2 +1,2 @@", "-a", "+b", " c", "\\ No newline at end of file", ""].join("\n"))).toEqual(["a\nc", "b\nc"]);
  // A new file whose only line has no break: the old side stays empty (a break would be a blank line).
  expect(texts(["@@ -0,0 +1 @@", "+x", "\\ No newline at end of file", ""].join("\n"))).toEqual(["", "x"]);
});
