// Dev entry for chat-bold.test.tsx and chat-bold.screens.test.tsx: the stream's bold in one page, inside `HeavierTextProvider`
// as the session draws it: strong text, a heading, a table header, inline code inside each of them and beside them, and
// the UI texts a tool row and a card set bold.
import { mount, Scroll, View } from "nsh";
import { Window } from "nsh/desktop";
import { HeavierTextProvider, UiText } from "../../../ui";
import { AppearanceProvider } from "../../../ui/appearance";
import { Markdown } from "../markdown/markdown";

export const BOLD_MARKDOWN = [
  "Plain body text, then **bold text** and **bold with `bold code` inside**, beside `plain code`.",
  "",
  "## Heading text with `heading code`",
  "",
  "| Header cell | `Header code` |",
  "| --- | --- |",
  "| Body cell | `body code` |",
  "",
  "# Heading one",
  "",
  "### Heading three",
  "",
  "Setext heading",
  "---",
  "",
  "> Quote with **quoted bold** and a [link in **bold link**](https://example.com).",
  "",
  "- List item with **list bold**",
  "",
  "> [!NOTE]",
  "> Alert with **alert bold**.",
].join("\n");

function Page() {
  return (
    <View class="flex-1 bg-surface0">
      <Scroll class="flex-1">
        <View class="w-full self-center gap-4 px-4 py-4" style={{ maxWidth: 820 }}>
          <Markdown text={BOLD_MARKDOWN} />
          <UiText weight="bold">Bold UI text</UiText>
          <UiText weight="semibold">Semibold UI text</UiText>
          <UiText mono weight="bold">Mono bold UI text</UiText>
        </View>
      </Scroll>
    </View>
  );
}

mount(() => (
  <Window id="main" title="Chat bold dev" defaultSize={{ width: 900, height: 700 }} titleBar={{ style: "hidden", controlsOffset: { x: 16, y: 14 } }}>
    <AppearanceProvider>
      <HeavierTextProvider>
        <Page />
      </HeavierTextProvider>
    </AppearanceProvider>
  </Window>
));
