// Throwaway dev entry for code-view.menu.test.tsx: one read-only code view with a long line (it scrolls
// sideways instead of wrapping), a probe reading the phone drawer's horizontal-scroll registry, and a
// toggle that unmounts the code view (its cleanup must unregister the scroll).
//   nsh test src/features/files/dev/code-view.menu.test.tsx
import { mount, signal, Text, View } from "nsh";
import { Window } from "nsh/desktop";
import { horizontalScrolledRight } from "../../../app/layout/mobile-panels";
import { Button } from "../../../ui/controls/button";
import { AppearanceProvider } from "../../../ui/appearance";
import { ReadOnlyCodeView } from "../../../ui/code-view";

const CODE = [
  "// a needle for the clipboard: findneedle-code-view",
  "export function backoff(attempt: number, base = 100): number {",
  "  return base * 2 ** attempt; // end-of-long-line-retry-backoff-dispatcher-queue-retry-backoff",
  "}",
  "export const label: string = backoff.name;",
].join("\n");

// Ninety lines: a right-click near the bottom must land the menu there, not below the tall view.
const TALL_CODE = Array.from({ length: 90 }, (_, index) => `export const tallLine${index + 1} = ${index + 1}; // tall-line-${index + 1}`).join("\n");

function Page() {
  const showing = signal(true);
  return (
    <View class="flex-1 gap-3 bg-surface0 p-4">
      <Text testID="code-view-hscroll">{horizontalScrolledRight() ? "scrolled-right" : "not-scrolled-right"}</Text>
      <Button testID="code-view-toggle" onPress={() => showing.set(!showing())}>
        Toggle code
      </Button>
      <If when={showing()}>
        <>
          <View class="h-[140px] w-[320px]">
            <ReadOnlyCodeView code={CODE} language="ts" fontSize={13} lineHeight={18} testID="code-view-editor" />
          </View>
          <View class="h-[460px] w-[480px]">
            <ReadOnlyCodeView code={TALL_CODE} language="ts" fontSize={13} lineHeight={18} testID="code-view-tall-editor" />
          </View>
        </>
      </If>
      <If when={!showing()}>
        <View testID="code-view-hidden">
          <Text>code hidden</Text>
        </View>
      </If>
    </View>
  );
}

mount(() => (
  <Window id="main" title="Code view dev" defaultSize={{ width: 900, height: 700 }} titleBar={{ style: "hidden", controlsOffset: { x: 16, y: 14 } }}>
    <AppearanceProvider>
      <Page />
    </AppearanceProvider>
  </Window>
));
