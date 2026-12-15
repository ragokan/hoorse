// Throwaway dev entry for the syntax-theme screenshots (code-themes.screens.test.tsx): one Markdown
// transcript with a fenced block in each language the screenshots compare, a long line, inline code beside
// a block, a Find mark inside the first block (findneedle, the entry's fixed Find) and a plain and an
// unknown-language fence at the end. The syntax theme and the app theme come from the test's storage,
// as a user's settings would set them (there is no light appearance to switch: nsh.json pins dark).
//   nsh test --target macos src/features/timeline/dev/code-themes.screens.test.tsx
import { mount, Scroll, View } from "nsh";
import { Window } from "nsh/desktop";
import { AppearanceProvider } from "../../../ui/appearance";
import { Markdown } from "../markdown/markdown";

/** The fixed fixture: short blocks, so one tall window shows them all in a single frame. */
const FIXTURE = [
  "Run `npm run check` first, then read the blocks below. Inline code sits next to a block, as here.",
  "",
  "```ts",
  "// A typed function; the findneedle word carries the Find mark",
  "export function total(prices: number[]): number {",
  "  return prices.reduce((sum, price) => sum + price, 0);",
  "}",
  "const longLine = \"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\";",
  "```",
  "",
  "```tsx",
  "export function Badge(props: { label: string }) {",
  "  return <span className=\"badge\">{props.label}</span>; // done",
  "}",
  "```",
  "",
  "```python",
  "# retry with backoff",
  "def backoff(attempt: int) -> float:",
  "    return min(30.0, 2 ** attempt) + 0.5",
  "```",
  "",
  "```rust",
  "// the dispatcher loop",
  "fn run(workers: usize) -> anyhow::Result<()> {",
  "    let job = Job::new(42);",
  "    Ok(())",
  "}",
  "```",
  "",
  "```go",
  "// fan out, then collect",
  "func run(jobs []Job) error {",
  "  return fanOut(jobs, 4) // 4 workers",
  "}",
  "```",
  "",
  "```json",
  "{",
  "  \"name\": \"hoorse\", \"version\": 3, \"stable\": true,",
  "  \"tags\": [\"chat\", \"code\"]",
  "}",
  "```",
  "",
  "```bash",
  "# build and test",
  "if ! bun run check; then",
  "  echo \"check failed\" >&2; exit 1;",
  "fi",
  "```",
  "",
  "```css",
  "/* the code block alike */",
  ".code-block {",
  "  color: #d6deeb; background: #2d2d2d;",
  "}",
  "```",
  "",
  "```html",
  "<section class=\"reply\">",
  "  <p>Changelog <strong>entry</strong></p>",
  "</section>",
  "```",
  "",
  "```yaml",
  "# the queue settings",
  "queue:",
  "  retries: 3",
  "  backoff: 250ms",
  "```",
  "",
  "```swift",
  "// shrink the window",
  "let reply = Reply(markdown: source, streaming: true)",
  "print(reply.count) // 42",
  "```",
  "",
  "```",
  "plain text, no language named",
  "second line 123",
  "```",
  "",
  "```frobnicate",
  "unknown language stays plain // end-of-fixture",
  "```",
].join("\n");

mount(() => (
  <Window id="main" title="Code themes dev" defaultSize={{ width: 1100, height: 3000 }} titleBar={{ style: "hidden", controlsOffset: { x: 16, y: 14 } }}>
    <AppearanceProvider>
      <View class="flex-1 bg-surface0">
        <Scroll class="flex-1" testID="code-themes-page">
          <View class="w-full self-center px-4 py-4" style={{ maxWidth: 820 }}>
            <Markdown text={FIXTURE} find={{ query: "findneedle", occurrence: 0 }} />
          </View>
        </Scroll>
      </View>
    </AppearanceProvider>
  </Window>
));