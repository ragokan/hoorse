// Throwaway dev entry for measuring Markdown code blocks under `nsh test --trace`
// (timeline.codeperf.test.tsx): thirty fenced blocks of forty lines, then a streaming
// block that grows a few lines per press of its button.
//   nsh test --trace src/features/timeline/dev/timeline.codeperf.test.tsx
import { mount, signal, Scroll, Text, View } from "nsh";
import { Window } from "nsh/desktop";
import { AppearanceProvider } from "../../../ui/appearance";
import { Markdown } from "../markdown/markdown";

function block(index: number): string {
  const lines = Array.from({ length: 40 }, (_, line) =>
    line === 0
      ? `// block ${index} opens here`
      : `export const value${index}_${line} = compute(${index * 100 + line}, "item-${index}-${line}"); // note ${line}`,
  );
  return ["```ts", ...lines, "```"].join("\n");
}

const STATIC = Array.from({ length: 30 }, (_, index) => block(index)).join("\n\n");

function PerfPage() {
  const streamed = signal("```ts\n// streaming start\nexport const seed = 1;\n");
  let grown = 0;
  const grow = () => {
    grown += 1;
    const lines = Array.from({ length: 4 }, (_, i) => `export const grown${grown}_${i} = step(${grown * 10 + i});`).join("\n");
    streamed.update((text) => text + lines + "\n");
  };
  return (
    <View class="flex-1" testID="codeperf-page">
      <View class="h-9 flex-row items-center gap-2 px-4">
        <View testID="codeperf-grow" class="rounded-md bg-surface2 px-2 py-1" onPress={grow}>
          <Text class="text-foreground">Grow the streaming block</Text>
        </View>
      </View>
      <Scroll class="flex-1" testID="codeperf-scroll">
        <View class="w-full self-center px-4 py-4" style={{ maxWidth: 820 }}>
          <Markdown text={STATIC} />
          <Markdown text={streamed()} streaming />
        </View>
      </Scroll>
    </View>
  );
}

mount(() => (
  <Window id="main" title="Code perf dev" defaultSize={{ width: 1100, height: 1200 }} titleBar={{ style: "hidden", controlsOffset: { x: 16, y: 14 } }}>
    <AppearanceProvider>
      <View class="flex-1 bg-surface0">
        <PerfPage />
      </View>
    </AppearanceProvider>
  </Window>
));