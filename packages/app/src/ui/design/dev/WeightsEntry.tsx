// One of each text the weight module reaches: a plain Text, UiText, the stream's Markdown (body, bold,
// a heading, inline code, a code block), a mono text, the read-only code Editor and the DiffView.
//   nsh test src/ui/design/weights.app.test.tsx
import { mount, Text, View } from "nsh";
import { Window } from "nsh/desktop";
import { DiffViewer } from "../../../features/timeline/rows/diff-viewer";
import { Markdown } from "../../../features/timeline/markdown/markdown";
import { AppearanceProvider } from "../../appearance";
import { fileCodeViewMetrics, ReadOnlyCodeView } from "../../code-view";
import { UiText } from "../../text";

const MARKDOWN = ["# Heading text", "", "Body text with **strong text** and `inline code`.", "", "```ts", "const fenced = 1;", "```"].join("\n");

function Page() {
  return (
    <View class="flex-1 gap-2 bg-surface0 p-6">
      <Text class="text-foreground">Plain page text</Text>
      <UiText>Normal text</UiText>
      <UiText weight="medium">Medium text</UiText>
      <UiText weight="bold">Bold text</UiText>
      <UiText mono>Mono text</UiText>
      <UiText mono weight="bold">Mono bold text</UiText>
      <Markdown text={MARKDOWN} />
      <View class="h-24" testID="code-editor">
        <ReadOnlyCodeView code={"const edited = 2;"} language="ts" {...fileCodeViewMetrics()} />
      </View>
      <View class="h-24" testID="diff">
        <DiffViewer size={{ rows: 0, characters: 0, label: "" }} oldValue={"const before = 1;"} newValue={"const after = 2;"} language="ts" />
      </View>
    </View>
  );
}

mount(() => (
  <Window id="main" title="Weights" defaultSize={{ width: 900, height: 900 }}>
    <AppearanceProvider>
      <Page />
    </AppearanceProvider>
  </Window>
));
