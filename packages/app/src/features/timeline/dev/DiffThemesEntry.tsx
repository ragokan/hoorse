// Throwaway dev entry for the diff screenshots (diff-themes.screens.test.tsx): one fixed page of tool-call
// details, each under its label, covering every surface the native DiffView change touches: an edit tool
// call's old/new diff (TypeScript, Python and Rust, and a language with no grammar), a patch tool call's
// unified diff (OpenCode's Index style, starting mid-file, and several files at once), a write tool call's
// content, an empty edit and a diff past the preview limit. The syntax theme and the app theme come from
// the test's storage, as a user's settings would set them (there is no light appearance to switch: nsh.json
// pins dark). The page goes through ToolCallDetailsContent, the surface the timeline shows, so this entry
// runs unchanged before and after the change inside it.
//   nsh test --target macos src/features/timeline/dev/diff-themes.screens.test.tsx
import { mount, Scroll, Text, View } from "nsh";
import { Window } from "nsh/desktop";
import { AppearanceProvider } from "../../../ui/appearance";
import type { ToolCallDetail } from "../../../core/index";
import { ToolCallDetailsContent } from "../rows/tool-call-details";

/** One labelled tool-call detail on the fixture page. */
interface Case {
  label: string;
  detail: ToolCallDetail;
}

const TS_OLD = [
  "// retry with backoff findneedle",
  "export function backoff(attempt: number): number {",
  "  const base = Math.min(30, 2 ** attempt);",
  "  const jitter = Math.random() * 1000;",
  "  return base + jitter;",
  "}",
  "export const label = \"backoff\";",
  "",
].join("\n");

const TS_NEW = [
  "// retry with backoff findneedle (capped)",
  "export function backoff(attempt: number): number {",
  "  const base = Math.min(30, 2 ** attempt) + jitter;",
  "  const jitter = Math.random() * 100;",
  "  return base + jitter;",
  "}",
  "const longLine = \"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\";",
  "export const label = \"backoff\";",
  "",
].join("\n");

const OPENCODE_PATCH = [
  "Index: src/dispatch/backoff.ts",
  "===================================================================",
  "--- src/dispatch/backoff.ts",
  "+++ src/dispatch/backoff.ts",
  "@@ -42,5 +42,6 @@ export function backoff(attempt: number): number {",
  " // retry with backoff",
  "-  const base = Math.min(30, 2 ** attempt);",
  "+  const base = Math.min(30, 2 ** attempt) + jitter;",
  "   return base;",
  " }",
  "+// end of the hunk",
  "",
].join("\n");

const MULTI_FILE_PATCH = [
  "diff --git a/src/a.ts b/src/a.ts",
  "--- a/src/a.ts",
  "+++ b/src/a.ts",
  "@@ -1,3 +1,3 @@",
  "-const a = 1;",
  "+const a = 2;",
  " context a",
  "diff --git a/src/b.py b/src/b.py",
  "--- a/src/b.py",
  "+++ b/src/b.py",
  "@@ -7,3 +7,3 @@ def go():",
  "-old = 1",
  "+new = 2",
  " context b",
  "",
].join("\n");

const FIRST_HUNK_PATCH = [
  "--- a/src/dispatch/backoff.ts",
  "+++ b/src/dispatch/backoff.ts",
  "@@ -1,3 +1,4 @@",
  " export function backoff(attempt: number): number {",
  "-  return Math.min(30, 2 ** attempt);",
  "+  const base = Math.min(30, 2 ** attempt);",
  "+  return Math.round(Math.random() * base);",
  " }",
  "",
].join("\n");

const CASES: Case[] = [
  {
    label: "Edit tool call, TypeScript, old and new text",
    detail: { type: "edit", filePath: "src/dispatch/backoff.ts", oldString: TS_OLD, newString: TS_NEW },
  },
  {
    label: "Patch tool call, unified diff starting mid-file",
    detail: { type: "edit", filePath: "src/dispatch/backoff.ts", unifiedDiff: OPENCODE_PATCH },
  },
  {
    label: "Patch tool calls, several files in one diff",
    detail: { type: "edit", filePath: "src/a.ts", unifiedDiff: MULTI_FILE_PATCH },
  },
  {
    label: "Edit tool call, Python",
    detail: {
      type: "edit",
      filePath: "src/queue.py",
      oldString: "# retry with backoff\ndef backoff(attempt):\n    return min(30, 2 ** attempt)\n",
      newString: "# retry with backoff\ndef backoff(attempt, cap=30):\n    return min(cap, 2 ** attempt) + 0.5\n",
    },
  },
  {
    label: "Edit tool call, Rust",
    detail: {
      type: "edit",
      filePath: "src/dispatch.rs",
      oldString: "fn total(prices: &[u32]) -> u32 {\n    prices.iter().sum()\n}\n",
      newString: "fn total(prices: &[u64]) -> u64 {\n    prices.iter().copied().sum()\n}\n",
    },
  },
  {
    label: "Edit tool call, a language with no grammar",
    detail: {
      type: "edit",
      filePath: "notes.frobnicate",
      oldString: "alpha one\nbeta two\n",
      newString: "alpha 1\nbeta two\ngamma three\n",
    },
  },
  {
    label: "Write tool call, its content",
    detail: {
      type: "write",
      filePath: "src/dispatch/write.ts",
      content: "export function writeLabel(): string {\n  return \"written\"; // a new file, every line added\n}\n",
    },
  },
  {
    label: "Edit tool call, empty",
    detail: { type: "edit", filePath: "src/empty.ts", oldString: "", newString: "" },
  },
  {
    label: "Patch tool call, one hunk from the first line (no heading)",
    detail: { type: "edit", filePath: "src/dispatch/backoff.ts", unifiedDiff: FIRST_HUNK_PATCH },
  },
  {
    label: "Edit tool call, past the preview limit",
    detail: {
      type: "edit",
      filePath: "notes.txt",
      unifiedDiff: Array.from({ length: 1001 }, (_, index) => `+line ${index}`).join("\n"),
    },
  },
];

mount(() => (
  <Window id="main" title="Diff themes dev" defaultSize={{ width: 1100, height: 2600 }} titleBar={{ style: "hidden", controlsOffset: { x: 16, y: 14 } }}>
    <AppearanceProvider>
      <View class="flex-1 bg-surface0">
        <Scroll class="flex-1" testID="diff-themes-page">
          <View class="w-full self-center gap-6 px-4 py-4" style={{ maxWidth: 820 }}>
            {CASES.map((c) => (
              <View class="gap-2">
                <Text class="text-foreground">{c.label}</Text>
                <ToolCallDetailsContent detail={c.detail} maxHeight={1600} />
              </View>
            ))}
            <Text class="text-foreground-muted">end-of-fixture</Text>
          </View>
        </Scroll>
      </View>
    </AppearanceProvider>
  </Window>
));
