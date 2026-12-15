// Dev entry for timeline.markdown-stream.test: ONE streaming reply with 24 code blocks (30 lines each),
// grown 40 characters per press of its button from inside the last block.
//   nsh test src/features/timeline/dev/timeline.markdown-stream.test.tsx
import { mount, signal, Scroll, Text, View } from "nsh";
import { Window } from "nsh/desktop";
import { AppearanceProvider } from "../../../ui/appearance";
import { Markdown } from "../markdown/markdown";

function codeBlock(index: number): string {
  const lines = Array.from({ length: 30 }, (_, line) =>
    line === 0
      ? `// block ${index} opens here`
      : `export const value${index}_${line} = compute(${index * 100 + line}, "item-${index}-${line}"); // note`,
  );
  return ["```ts", ...lines, "```"].join("\n");
}

const FULL = Array.from({ length: 24 }, (_, i) =>
  [`Step ${i + 1}: the next change keeps the same shape as before and explains why it is needed here.`, "", codeBlock(i), ""].join("\n"),
).join("\n");
const START = FULL.lastIndexOf("```ts") + 200;
const CHUNK = 40;

function StreamPage() {
  const shown = signal(FULL.slice(0, START));
  const grow = () => shown.update((text) => FULL.slice(0, Math.min(FULL.length, text.length + CHUNK)));
  return (
    <View class="flex-1" testID="stream-page">
      <View class="h-9 flex-row items-center gap-2 px-4">
        <View testID="stream-grow" class="rounded-md bg-surface2 px-2 py-1" onPress={grow}>
          <Text class="text-foreground">Grow</Text>
        </View>
      </View>
      <Scroll class="flex-1" testID="stream-scroll">
        <View class="w-full self-center px-4 py-4" style={{ maxWidth: 820 }}>
          <Markdown text={shown()} streaming />
        </View>
      </Scroll>
    </View>
  );
}

mount(() => (
  <Window id="main" title="Stream dev" defaultSize={{ width: 1100, height: 1200 }} titleBar={{ style: "hidden", controlsOffset: { x: 16, y: 14 } }}>
    <AppearanceProvider>
      <View class="flex-1 bg-surface0">
        <StreamPage />
      </View>
    </AppearanceProvider>
  </Window>
));