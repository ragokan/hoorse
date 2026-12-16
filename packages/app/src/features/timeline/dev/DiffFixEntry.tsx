// Throwaway dev entry for the diff review-fix tests (timeline.diff-native.test.tsx): an edit whose last
// line gains a following line with no final break (e1), an LF-to-CRLF-only edit, a binary patch, and a
// streaming edit that grows on its button (100 lines, +20 a press).
//   nsh test src/features/timeline/dev/timeline.diff-native.test.tsx
import { mount, signal, Scroll, Text, View } from "nsh";
import { Window } from "nsh/desktop";
import { AppearanceProvider } from "../../../ui/appearance";
import type { ToolCallDetail } from "../../../core/index";
import { ToolCallDetailsContent } from "../rows/tool-call-details";

/** A Code Mode script on one long line (the JSON input of an `execute` call), with a mark to find it by. */
const SCRIPT = "const scrollmark = await tools.shell({ command: 'ls -la packages/app/src/features/timeline && cat packages/app/src/features/timeline/rows/tool-call-details.tsx | grep -n wrap' }); return scrollmark.output.split('\\n').filter(Boolean).length;";

/** One long changed line (a config value), with a mark to find it by, and the lines around it. */
const LONG = (mark: string) => ({
  type: "edit" as const,
  filePath: "src/config.ts",
  oldString: ["const a = 1;", `export const ${mark} = "https://example.com/a/very/long/path/that/goes/on/and/on/for/far/more/than/a/phone/is/wide?query=old&other=1&more=values&and=more";`, "const b = 2;"].join("\n"),
  newString: ["const a = 1;", `export const ${mark} = "https://example.com/a/very/long/path/that/goes/on/and/on/for/far/more/than/a/phone/is/wide?query=new&other=2&more=values&and=even-more-values-here";`, "const b = 2;"].join("\n"),
});

const BINARY_PATCH = [
  "diff --git a/assets/chart.bin b/assets/chart.bin",
  "index 1111111..2222222 100644",
  "Binary files a/assets/chart.bin and b/assets/chart.bin differ",
  "",
].join("\n");

function streamingLines(count: number): string {
  return Array.from({ length: count }, (_, i) => `export const line${i} = ${i};`).join("\n");
}

function FixPage() {
  const streamed = signal<ToolCallDetail>({
    type: "edit",
    filePath: "src/streaming.ts",
    oldString: streamingLines(100),
    newString: streamingLines(100).replace("line50 = 50", "line50 = 5000"),
  });
  let lines = 100;
  const grow = () => {
    lines += 20;
    streamed.update((detail) =>
      detail.type === "edit" ? { ...detail, newString: streamingLines(lines).replace("line50 = 50", "line50 = 5000") } : detail,
    );
  };
  const section = (label: string, detail: ToolCallDetail, wrap?: boolean) => (
    <View class="gap-2">
      <Text class="text-foreground">{label}</Text>
      <ToolCallDetailsContent detail={detail} maxHeight={1600} wrap={wrap} />
    </View>
  );
  return (
    <View class="flex-1" testID="diff-fix-page">
      <Scroll class="flex-1">
        <View class="w-full self-center gap-6 px-4 py-4" style={{ maxWidth: 820 }}>
          {section("e1 edit", { type: "edit", filePath: "src/e1.ts", oldString: "a\nb", newString: "a\nb\nc" })}
          {section("crlf edit", { type: "edit", filePath: "src/crlf.ts", oldString: "a\r\nb\r\n", newString: "a\nb\n" })}
          {section("binary patch", { type: "edit", filePath: "assets/chart.bin", unifiedDiff: BINARY_PATCH })}
          {section("mixed binary patch", {
            type: "edit",
            filePath: "assets/chart.bin",
            unifiedDiff: [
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
            ].join("\n"),
          })}
          {section("final newline added", { type: "edit", filePath: "src/final.ts", oldString: "x", newString: "x\n" })}
          {section("final newline removed", { type: "edit", filePath: "src/final.ts", oldString: "x\n", newString: "x" })}
          {section("trailing blanks added", { type: "edit", filePath: "src/final.ts", oldString: "a\nb", newString: "a\nb\n\n" })}
          {section("plain binary patch", {
            type: "edit",
            filePath: "img.bin",
            unifiedDiff: ["@@ -1,1 +1,1 @@", "-ax", "+ay", "Binary files img.bin and img2.bin differ", "@@ -1,1 +1,1 @@", "-bx", "+by", ""].join("\n"),
          })}
          {section("final newline only, patch (old side bare)", {
            type: "edit",
            filePath: "src/fnl.ts",
            unifiedDiff: ["@@ -1,1 +1,1 @@", "-const x = 1;", "\\ No newline at end of file", "+const x = 1;", ""].join("\n"),
          })}
          {section("final newline only, patch (new side bare)", {
            type: "edit",
            filePath: "src/fnl.ts",
            unifiedDiff: ["@@ -1,1 +1,1 @@", "-const x = 1;", "+const x = 1;", "\\ No newline at end of file", ""].join("\n"),
          })}
          {section("script input, in the sheet", { type: "unknown", input: { code: SCRIPT }, output: null })}
          {section("script input, in a card", { type: "unknown", input: { code: SCRIPT.replace("scrollmark", "wrapmark") }, output: null }, true)}
          {section("long diff, in the sheet", LONG("scrollline"))}
          {section("long diff, in a card", LONG("wrapline"), true)}
          <View class="gap-2">
            <Text class="text-foreground">streaming edit</Text>
            <View testID="diff-fix-grow" class="rounded-(--radius-small) bg-surface2 px-2 py-1" onPress={grow}>
              <Text class="text-foreground">Grow by twenty lines</Text>
            </View>
            <ToolCallDetailsContent detail={streamed()} maxHeight={1600} />
          </View>
          <Text class="text-foreground-muted">end-of-fixture</Text>
        </View>
      </Scroll>
    </View>
  );
}

mount(() => (
  <Window id="main" title="Diff fix dev" defaultSize={{ width: 1100, height: 1200 }} titleBar={{ style: "hidden", controlsOffset: { x: 16, y: 14 } }}>
    <AppearanceProvider>
      <View class="flex-1 bg-surface0">
        <FixPage />
      </View>
    </AppearanceProvider>
  </Window>
));