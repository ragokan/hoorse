// Throwaway dev entry for the lone-CR gutter case: one read tool
// detail whose content carries a lone carriage return, which the Editor counts as a line break
// but a plain split on \n does not.
import { Scroll, Text, View } from "nsh";
import { weightClass } from "../../../ui/design/weights";
import { ToolCallDetailsContent } from "../../timeline/rows/tool-call-details";
import { mountDev } from "../../../testing/dev-window";

const READ_CODE = "export const alpha = 1;\rexport const beta = 2;\nexport const gamma = 3;";

function Page() {
  return (
    <View class="flex-1 bg-surface0">
      <Scroll class="flex-1" testID="tool-code-cr-page">
        <View class="w-full self-center gap-6 px-4 py-4" style={{ maxWidth: 820 }}>
          <View class="gap-2" testID="cr-read-section">
            <Text class={`text-foreground ${weightClass("semibold")}`}>Read tool details, offset 128, a lone CR</Text>
            <ToolCallDetailsContent detail={{ type: "read", filePath: "src/retry/backoff.ts", content: READ_CODE, offset: 128 }} maxHeight={400} />
          </View>
        </View>
      </Scroll>
    </View>
  );
}

mountDev("Tool code CR dev", 1100, 800, Page);
