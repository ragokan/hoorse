// Throwaway dev entry for the tool code box sizing (file-views.editor.test.tsx): read and write
// tool details at 300 rows (inside the 1,000-row cap, where the box grows with its text and the
// details pane scrolls, as the TSX code did before the Editor) and at 1,200 rows (past the cap,
// where the Editor shows a 400-row window and scrolls inside itself):
//   - a read at offset 128, 300 lines: the TSX gutter carries 128 to 427 beside the Editor,
//   - a read at offset 128, 1,200 lines: past the cap, no gutter carries the offset,
//   - a read at offset 1, 1,200 lines: past the cap, no gutter (the window mounts too much with one),
//   - a write, 1,200 lines: past the cap, no gutter (a write never had one).
//   nsh test src/features/files/dev/file-views.editor.test.tsx
import { mount, Scroll, Text, View } from "nsh";
import { Window } from "nsh/desktop";
import { AppearanceProvider } from "../../../ui/appearance";
import { ToolCallDetailsContent } from "../../timeline/rows/tool-call-details";

/** `count` numbered lines of the same shape, for long fixtures. */
function numberedLines(name: string, count: number): string {
  return (
    Array.from({ length: count }, (_, index) => {
      const n = index + 1;
      return "export const " + name + "Line" + n + " = compute(" + n + ", \"item-" + n + "\"); // " + name + "-line-" + n;
    }).join("\n")
  );
}

function Section(props: { title: string; testID: string; children?: unknown }) {
  return (
    <View class="gap-2" testID={props.testID}>
      <Text class="text-foreground font-semibold">{props.title}</Text>
      <View>{props.children as never}</View>
    </View>
  );
}

function Page() {
  return (
    <View class="flex-1 bg-surface0">
      <Scroll class="flex-1" testID="tool-code-sizing-page">
        <View class="w-full self-center gap-6 px-4 py-4" style={{ maxWidth: 820 }}>
          <Section title="Read tool details, offset 128, 300 lines (TSX gutter)" testID="sizing-read-300-section">
            <ToolCallDetailsContent
              detail={{ type: "read", filePath: "src/retry/backoff.ts", content: numberedLines("sizingread300", 300), offset: 128 }}
              maxHeight={400}
            />
          </Section>
          <Section title="Read tool details, offset 128, 1,200 lines (past the cap, no gutter)" testID="sizing-read-1200-offset-section">
            <ToolCallDetailsContent
              detail={{ type: "read", filePath: "src/retry/backoff.ts", content: numberedLines("sizingreadoffset", 1200), offset: 128 }}
              maxHeight={400}
            />
          </Section>
          <Section title="Read tool details, offset 1, 1,200 lines (past the cap, no gutter)" testID="sizing-read-1200-start-section">
            <ToolCallDetailsContent
              detail={{ type: "read", filePath: "src/retry/backoff.ts", content: numberedLines("sizingreadstart", 1200), offset: 1 }}
              maxHeight={400}
            />
          </Section>
          <Section title="Write tool details, 1,200 lines (past the cap, no gutter)" testID="sizing-write-1200-section">
            <ToolCallDetailsContent
              detail={{ type: "write", filePath: "src/retry/page.tsx", content: numberedLines("sizingwrite", 1200) }}
              maxHeight={400}
            />
          </Section>
        </View>
      </Scroll>
    </View>
  );
}

mount(() => (
  <Window id="main" title="Tool code sizing dev" defaultSize={{ width: 1100, height: 1200 }} titleBar={{ style: "hidden", controlsOffset: { x: 16, y: 14 } }}>
    <AppearanceProvider>
      <Page />
    </AppearanceProvider>
  </Window>
));