// Dev entry for the timeline.stream-wrap test: one reply with fenced code (long lines, in a list item too) that streams, then
// settles at the press of its button, in a phone-width column.
//   nsh test src/features/timeline/dev/timeline.entries.test.tsx
import { mount, signal, Text, View } from "nsh";
import { AppearanceProvider } from "../../../ui/appearance";
import { Markdown } from "../markdown/markdown";

const REPLY = [
  "Here is the retry helper, with a long line in each fence:",
  "",
  "```ts",
  "export async function dispatchWithBackoff(job: Job, attempts = 5): Promise<DispatchResult | undefined> { return retry(job, attempts); }",
  "const short = 1;",
  "```",
  "",
  "1. Then the shell script:",
  "",
  "   ```bash",
  "   curl --fail --silent --show-error --retry 5 --retry-delay 2 --max-time 30 https://example.test/api/v2/health/check?verbose=true",
  "   ```",
  "",
  "That is everything.",
].join("\n");

function Page() {
  const streaming = signal(true);
  return (
    <View class="flex-1 bg-surface0 px-4 pt-6">
      <View testID="settle" class="rounded-(--radius-small) bg-surface2 px-2 py-1" onPress={() => streaming.set(false)}>
        <Text class="text-foreground">Settle</Text>
      </View>
      <View testID="reply">
        <Markdown text={REPLY} streaming={streaming()} />
      </View>
    </View>
  );
}

mount(() => (
  <AppearanceProvider>
    <Page />
  </AppearanceProvider>
));
