// Dev entry for timeline.indented-fence.test: fences indented under list items (a numbered item's 4-space
// fence and a nested list's deeper fence), each with a 3,000-character line; the nested block also passes
// the 2,000-line limit, so it must stay plain.
//   nsh test src/features/timeline/dev/timeline.indented-fence.test.tsx
import { mount, Scroll, View } from "nsh";
import { Window } from "nsh/desktop";
import { AppearanceProvider } from "../../../ui/appearance";
import { Markdown } from "../markdown/markdown";

const LONG = "a".repeat(3000);
// Past the 2,000-line limit by count alone (under the 50 KiB byte bound).
const LIMIT_LINES = Array.from({ length: 2001 }, (_, i) => `      export const v${i}=${i};`);

const FIXTURE = [
  "1. First item with a fence:",
  "",
  "    ```ts",
  "    // indented fence opens",
  `    const longLine = "${LONG}";`,
  "    ```",
  "",
  "- Outer item",
  "  - Nested item with a fence:",
  "",
  "      ```ts",
  "      // nested fence opens",
  `      const nestedLong = "${LONG}";`,
  ...LIMIT_LINES,
  "      ```",
].join("\n");

mount(() => (
  <Window id="main" title="Indented fence dev" defaultSize={{ width: 1100, height: 1200 }} titleBar={{ style: "hidden", controlsOffset: { x: 16, y: 14 } }}>
    <AppearanceProvider>
      <View class="flex-1 bg-surface0">
        <Scroll class="flex-1" testID="indented-fence-page">
          <View class="w-full self-center px-4 py-4" style={{ maxWidth: 600 }}>
            <Markdown text={FIXTURE} />
          </View>
        </Scroll>
      </View>
    </AppearanceProvider>
  </Window>
));