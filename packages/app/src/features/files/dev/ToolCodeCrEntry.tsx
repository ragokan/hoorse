// Throwaway dev entry for the lone-CR gutter case (file-views.editor.test.tsx): one read tool
// detail whose content carries a lone carriage return, which the Editor counts as a line break
// but a plain split on \n does not.
//   nsh test src/features/files/dev/file-views.editor.test.tsx
import { mount, Scroll, Text, View } from "nsh";
import { Window } from "nsh/desktop";
import { AppearanceProvider } from "../../../ui/appearance";
import { ToolCallDetailsContent } from "../../timeline/rows/tool-call-details";

const READ_CODE = "export const alpha = 1;\rexport const beta = 2;\nexport const gamma = 3;";

function Page() {
  return (
    <View class="flex-1 bg-surface0">
      <Scroll class="flex-1" testID="tool-code-cr-page">
        <View class="w-full self-center gap-6 px-4 py-4" style={{ maxWidth: 820 }}>
          <View class="gap-2" testID="cr-read-section">
            <Text class="text-foreground font-semibold">Read tool details, offset 128, a lone CR</Text>
            <ToolCallDetailsContent detail={{ type: "read", filePath: "src/retry/backoff.ts", content: READ_CODE, offset: 128 }} maxHeight={400} />
          </View>
        </View>
      </Scroll>
    </View>
  );
}

mount(() => (
  <Window id="main" title="Tool code CR dev" defaultSize={{ width: 1100, height: 800 }} titleBar={{ style: "hidden", controlsOffset: { x: 16, y: 14 } }}>
    <AppearanceProvider>
      <Page />
    </AppearanceProvider>
  </Window>
));
