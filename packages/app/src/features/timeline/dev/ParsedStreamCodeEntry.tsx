// Dev entry for timeline.markdown-parsed-stream.test: ONE streaming reply with 24 code blocks (30 lines each)
// plus a **bold `code`** line (the code-weight restyle), a quote and a bare URL, grown 40 characters per press
// of its button from inside the last block. "Count parses" reports the JS TextView.parse calls so far.
//   nsh test src/features/timeline/dev/timeline.markdown-parsed-stream.test.tsx
import { mount, Scroll, signal, Text, View } from "nsh";
import { Window } from "nsh/desktop";
import { TextView } from "nsh/base";
import { AppearanceProvider } from "../../../ui/appearance";
import { Markdown } from "../markdown/markdown";

// Counts the JS parses the app makes (a wrapper on the shared TextView.parse; the count is read on demand).
let parses = 0;
const originalParse = TextView.parse;
(TextView as { parse: typeof originalParse }).parse = (...args: Parameters<typeof originalParse>) => {
  parses += 1;
  return originalParse(...args);
};

function codeBlock(index: number): string {
  const lines = Array.from({ length: 30 }, (_, line) =>
    line === 0
      ? `// block ${index} opens here`
      : `export const value${index}_${line} = compute(${index * 100 + line}, "item-${index}-${line}"); // note`,
  );
  return ["```ts", ...lines, "```"].join("\n");
}

const BASE = [
  "> A quoted note: the guide is at https://example.com/guide for the rest.",
  "",
  "Run **bold `code`** first, then each step keeps the same shape and explains why it is needed here.",
  "",
  ...Array.from({ length: 24 }, (_, i) => [
    `Step ${i + 1}: update \`src/dispatch/step-${i}.ts\`, check \`src/tests/step-${i}.test.ts\`, then read [the notes](docs/step-${i}.md).`,
    "",
    codeBlock(i),
    "",
  ].join("\n")),
].join("\n");
const START = BASE.lastIndexOf("```ts") + 200;
// The marker the presses append: spliced in past the first 340 grown characters, so it is absent from
// the opening slice and on screen only once the growing text reaches it (the gate checks both sides).
const MARKER_AT = 340;
const FULL = BASE.slice(0, START + MARKER_AT) + "streamgrownmarker" + BASE.slice(START + MARKER_AT);
const CHUNK = 40;

function StreamPage() {
  const shown = signal(FULL.slice(0, START));
  const count = signal("parses=0");
  const grow = () => shown.update((text) => FULL.slice(0, Math.min(FULL.length, text.length + CHUNK)));
  const readCount = () => count.set(`parses=${parses}`);
  return (
    <View class="flex-1" testID="parsed-stream-page">
      <View class="h-9 flex-row items-center gap-2 px-4">
        <View testID="parsed-stream-grow" class="rounded-md bg-surface2 px-2 py-1" onPress={grow}>
          <Text class="text-foreground">Grow</Text>
        </View>
        <View testID="parse-count-read" class="rounded-md bg-surface2 px-2 py-1" onPress={readCount}>
          <Text class="text-foreground">Count parses</Text>
        </View>
        <Text testID="parse-count" class="text-foreground-muted">{count()}</Text>
      </View>
      <Scroll class="flex-1" testID="parsed-stream-scroll">
        <View class="w-full self-center px-4 py-4" style={{ maxWidth: 820 }}>
          <Markdown text={shown()} folderRoot="/fixture/project" streaming />
        </View>
      </Scroll>
    </View>
  );
}

mount(() => (
  <Window id="main" title="Parsed stream dev" defaultSize={{ width: 1100, height: 1200 }} titleBar={{ style: "hidden", controlsOffset: { x: 16, y: 14 } }}>
    <AppearanceProvider>
      <View class="flex-1 bg-surface0">
        <StreamPage />
      </View>
    </AppearanceProvider>
  </Window>
));
