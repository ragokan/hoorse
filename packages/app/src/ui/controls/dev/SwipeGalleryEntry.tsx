// The lightbox over a gallery of three coloured images, for the Android swipe/zoom device test and its frames.
import { mount, signal, Text, View } from "nsh";
import { Lightbox, type LightboxSource } from "../lightbox";
import { Pressable } from "../pressable";

const SAMPLE = (fill: string, label: string) =>
  `data:image/svg+xml;utf8,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="400" height="300"><rect width="400" height="300" fill="${fill}"/><text x="200" y="160" font-size="48" text-anchor="middle" fill="#ffffff">${label}</text></svg>`)}`;
const PAGES: LightboxSource[] = [
  { type: "uri", uri: SAMPLE("#c2410c", "One"), contentSize: { width: 400, height: 300 } },
  { type: "uri", uri: SAMPLE("#2563eb", "Two"), contentSize: { width: 400, height: 300 } },
  { type: "uri", uri: SAMPLE("#15803d", "Three"), contentSize: { width: 400, height: 300 } },
];

function Demo() {
  const page = signal<number | null>(null);
  return (
    <View class="flex-1 bg-surface0 p-4">
      <Pressable onPress={() => page.set(0)} testID="open-swipe">
        <Text class="text-foreground">Open swipe gallery</Text>
      </Pressable>
      <Lightbox
        source={page() === null ? null : PAGES[page() ?? 0]}
        onClose={() => page.set(null)}
        gallery={{
          index: page() ?? 0,
          count: PAGES.length,
          onNavigate: (direction) => page.set(Math.min(PAGES.length - 1, Math.max(0, (page() ?? 0) + direction))),
        }}
      />
    </View>
  );
}
mount(() => <Demo />);
