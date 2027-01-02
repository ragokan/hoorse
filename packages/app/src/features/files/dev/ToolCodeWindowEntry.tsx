// Throwaway dev entry for the past-cap mount ceiling: two toggles
// mounting, one at a time, a 2,000-row read at offset 1 and a 2,000-row write (both past the
// cap), so each one's mount items can be
// measured as the delta its toggle adds.
import { signal, Text, View } from "nsh";
import { weightClass } from "../../../ui/design/weights";
import { Button } from "../../../ui";
import { ToolCallDetailsContent } from "../../timeline/rows/tool-call-details";
import { mountDev } from "../../../testing/dev-window";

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
        <Text class={`text-foreground ${weightClass("semibold")}`}>Read tool details, offset 1, 2,000 lines</Text>
        <Button testID="tool-code-window-read-toggle" onPress={() => showRead.set(!showRead())}>
          Toggle the 2,000-row read
        </Button>
        <If when={showRead()}>
          <ToolCallDetailsContent detail={{ type: "read", filePath: "src/retry/backoff.ts", content: numberedLines("windowread", 2000), offset: 1 }} maxHeight={400} />
        </If>
      </View>
      <View class="gap-2" testID="window-write-section">
        <Text class={`text-foreground ${weightClass("semibold")}`}>Write tool details, 2,000 lines</Text>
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

mountDev("Tool code window dev", 1100, 1200, Page);
