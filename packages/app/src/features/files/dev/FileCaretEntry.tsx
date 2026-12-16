// Dev entry for the caret-scroll test (F4): a file Source view carrying a line target
// deep in its page, and a read tool detail in a 200px host, so the pane scrolls.
import { mount, signal, Text, View } from "nsh";
import { Button } from "../../../ui/controls/button";
import { Window } from "nsh/desktop";
import { AppearanceProvider } from "../../../ui/appearance";
import { weightClass } from "../../../ui/design/weights";
import { TextFilePanel } from "../components/text-file";
import type { PanelFile } from "../logic/file-handle";
import { ToolCallDetailsContent } from "../../timeline/rows/tool-call-details";

/** `count` numbered lines of the same shape, for long fixtures. */
function numberedLines(name: string, count: number, start = 1): string[] {
  return Array.from({ length: count }, (_, index) => {
    const n = start + index;
    return "export const " + name + "Line" + n + " = compute(" + n + "); // " + name + "-line-" + n;
  });
}

const FILE_CODE = [...numberedLines("caretfile", 80), ""].join("\n");
const READ_CODE = [...numberedLines("caretread", 48), ""].join("\n");

/** A PanelFile over fixed text: the read resolves at once, nothing watches. */
function fixtureFile(path: string, content: string): PanelFile {
  const name = path.split("/").pop() ?? path;
  const dot = name.lastIndexOf(".");
  const bytes = new TextEncoder().encode(content);
  return {
    path,
    name,
    extension: dot < 0 ? "" : name.slice(dot + 1).toLowerCase(),
    size: bytes.length,
    modifiedAt: "2026-12-10T00:00:00.000Z",
    mimeType: "text/plain",
    readText: async () => content,
    readBytes: async () => bytes,
    url: async () => "",
    watch: () => () => {},
  };
}

const FILE_PANEL = fixtureFile("/Users/demo/code/aurora/src/caret.ts", FILE_CODE);

function Page() {
  const showTool = signal(true);
  return (
    <View class="flex-1 gap-6 bg-surface0 px-4 py-4">
      <View class="gap-2" testID="file-view-section">
        <Text class={`text-foreground ${weightClass("semibold")}`}>File Source view (80 lines, target line 60)</Text>
        <View style={{ height: 340 }}>
          <TextFilePanel
            scope={{ hostId: "local", folder: "/Users/demo/code/aurora", sessionId: null }}
            file={FILE_PANEL}
            absolutePath={FILE_PANEL.path}
            location={() => ({ path: "src/caret.ts", lineStart: 60 })}
            revision={() => 1}
            active={() => true}
          />
        </View>
      </View>
      <Button testID="tool-toggle" onPress={() => showTool.set(!showTool())}>
        Toggle tool details
      </Button>
      <If when={showTool()}>
        <View class="gap-2" testID="tool-read-section">
          <Text class={`text-foreground ${weightClass("semibold")}`}>Read tool details, 200px host</Text>
          <ToolCallDetailsContent detail={{ type: "read", filePath: "src/caret.ts", content: READ_CODE, offset: 1 }} maxHeight={200} />
        </View>
      </If>
    </View>
  );
}

mount(() => (
  <Window id="main" title="File caret dev" defaultSize={{ width: 1100, height: 1200 }} titleBar={{ style: "hidden", controlsOffset: { x: 16, y: 14 } }}>
    <AppearanceProvider>
      <Page />
    </AppearanceProvider>
  </Window>
));
