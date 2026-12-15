// Throwaway dev entry for measuring the code and file views under `nsh test --trace`
// (file-views.perf.test.tsx): a 1,000-line file page (the paging bound), a 300-line read
// and write tool detail, then buttons that open a 5,000-line and a 50,000-line file (each
// read whole in the desktop Editor).
//   nsh test --trace src/features/files/dev/file-views.perf.test.tsx
import { mount, signal, Scroll, Text, View } from "nsh";
import { Window } from "nsh/desktop";
import { AppearanceProvider } from "../../../ui/appearance";
import { TextFilePanel } from "../components/text-file";
import type { PanelFile } from "../logic/file-handle";
import { ToolCallDetailsContent } from "../../timeline/rows/tool-call-details";

function codeLines(name: string, count: number): string {
  return (
    Array.from({ length: count }, (_, line) =>
      line === 0
        ? "// " + name + " opens here"
        : "export const " + name + "Value" + line + " = compute(" + line + ", \"item-" + line + "\"); // note " + line,
    ).join("\n") + "\n"
  );
}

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

const PAGE_FILE = fixtureFile("/Users/demo/code/aurora/src/retry/page.ts", codeLines("page", 1000));
const READ_CODE = codeLines("read", 300);
const WRITE_CODE = codeLines("write", 300);
const LARGE: Record<string, string> = {
  "5000": codeLines("large5k", 5000),
  "20000": codeLines("large20k", 20000),
  "50000": codeLines("large50k", 50000),
};

function PerfPage() {
  const large = signal("");
  const panel = () => {
    const size = large();
    if (!size) return null;
    const file = fixtureFile("/Users/demo/code/aurora/src/retry/large" + size + ".ts", LARGE[size]!);
    return (
      <TextFilePanel
        scope={{ hostId: "local", folder: "/Users/demo/code/aurora", sessionId: null }}
        file={file}
        absolutePath={file.path}
        location={() => ({ path: "src/retry/large" + size + ".ts" })}
        revision={() => 0}
        active={() => true}
      />
    );
  };
  return (
    <View class="flex-1 bg-surface0" testID="fileperf-page">
      <View class="h-9 flex-row items-center gap-2 px-4">
        <View testID="fileperf-open-5000" class="rounded-md bg-surface2 px-2 py-1" onPress={() => large.set("5000")}>
          <Text class="text-foreground">Open the 5,000-line file</Text>
        </View>
        <View testID="fileperf-open-20000" class="rounded-md bg-surface2 px-2 py-1" onPress={() => large.set("20000")}>
          <Text class="text-foreground">Open the 20,000-line file</Text>
        </View>
        <View testID="fileperf-open-50000" class="rounded-md bg-surface2 px-2 py-1" onPress={() => large.set("50000")}>
          <Text class="text-foreground">Open the 50,000-line file</Text>
        </View>
      </View>
      <Scroll class="flex-1" testID="fileperf-scroll">
        <View class="w-full self-center gap-6 px-4 py-4" style={{ maxWidth: 820 }}>
          <View style={{ height: 480 }}>
            <TextFilePanel
              scope={{ hostId: "local", folder: "/Users/demo/code/aurora", sessionId: null }}
              file={PAGE_FILE}
              absolutePath={PAGE_FILE.path}
              location={() => ({ path: "src/retry/page.ts" })}
              revision={() => 0}
              active={() => true}
            />
          </View>
          <ToolCallDetailsContent detail={{ type: "read", filePath: "src/retry/page.ts", content: READ_CODE, offset: 1 }} maxHeight={300} />
          <ToolCallDetailsContent detail={{ type: "write", filePath: "src/retry/page.tsx", content: WRITE_CODE }} maxHeight={300} />
          <If when={large()}>
            <View style={{ height: 480 }}>{panel()}</View>
          </If>
        </View>
      </Scroll>
    </View>
  );
}

mount(() => (
  <Window id="main" title="File perf dev" defaultSize={{ width: 1100, height: 1200 }} titleBar={{ style: "hidden", controlsOffset: { x: 16, y: 14 } }}>
    <AppearanceProvider>
      <PerfPage />
    </AppearanceProvider>
  </Window>
));