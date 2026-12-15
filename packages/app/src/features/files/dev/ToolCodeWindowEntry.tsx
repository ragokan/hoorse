// Throwaway dev entry for the past-cap mount ceiling (file-views.editor.test.tsx): two toggles
// mounting, one at a time, a 2,000-row read at offset 1 and a 2,000-row write (both past the
// cap), so each one's mount items can be
// measured as the delta its toggle adds.
//   nsh test src/features/files/dev/file-views.editor.test.tsx
import { mount, signal, Text, View } from "nsh";
import { Window } from "nsh/desktop";
import { AppearanceProvider } from "../../../ui/appearance";
import { Button } from "../../../ui/controls/button";
import { ToolCallDetailsContent } from "../../timeline/rows/tool-call-details";

/** `count` numbered lines of the same shape, for long fixtures. */
function numberedLines(name: string, count: number): string {
  return Array.from({ length: count }, (_, index) => {
    const n = index + 1;
    return "export const " + name + "Line" + n + " = compute(" + n + "); // " + name + "-line-" + n;
  }).join("\n");
}

function Page() {
  const showRead = signal(false);
  const showWrite = signal(false);
  return (
    <View class="flex-1 gap-6 bg-surface0 px-4 py-4">
      <View class="gap-2" testID="window-read-section">
        <Text class="text-foreground font-semibold">Read tool details, offset 1, 2,000 lines</Text>
        <Button testID="tool-code-window-read-toggle" onPress={() => showRead.set(!showRead())}>
          Toggle the 2,000-row read
        </Button>
        <If when={showRead()}>
          <ToolCallDetailsContent detail={{ type: "read", filePath: "src/retry/backoff.ts", content: numberedLines("windowread", 2000), offset: 1 }} maxHeight={400} />
        </If>
      </View>
      <View class="gap-2" testID="window-write-section">
        <Text class="text-foreground font-semibold">Write tool details, 2,000 lines</Text>
        <Button testID="tool-code-window-write-toggle" onPress={() => showWrite.set(!showWrite())}>
          Toggle the 2,000-row write
        </Button>
        <If when={showWrite()}>
          <ToolCallDetailsContent detail={{ type: "write", filePath: "src/retry/page.tsx", content: numberedLines("windowwrite", 2000) }} maxHeight={400} />
        </If>
      </View>
    </View>
  );
}

mount(() => (
  <Window id="main" title="Tool code window dev" defaultSize={{ width: 1100, height: 1200 }} titleBar={{ style: "hidden", controlsOffset: { x: 16, y: 14 } }}>
    <AppearanceProvider>
      <Page />
    </AppearanceProvider>
  </Window>
));
