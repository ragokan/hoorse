// The lightbox over a gallery of three pages (lightbox.touch.test.tsx): an image, then two notices.
import { host, mount, signal, Text, View } from "nsh";
import { type LightboxSource, Lightbox } from "../lightbox";
import { Pressable } from "../pressable";
import { toast } from "../toast";

// A checkerboard with a ring, so the zoom shows detail (a plain colour looks the same zoomed).
const CELLS = Array.from({ length: 12 * 16 }, (_, i) => {
  const x = i % 16;
  const y = Math.floor(i / 16);
  return (x + y) % 2 === 0 ? `<rect x="${x * 25}" y="${y * 25}" width="25" height="25" fill="#4f46e5"/>` : "";
}).join("");
const SAMPLE = `data:image/svg+xml;utf8,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="400" height="300"><rect width="400" height="300" fill="#a5b4fc"/>${CELLS}<circle cx="200" cy="150" r="70" fill="none" stroke="#f59e0b" stroke-width="10"/></svg>`)}`;
const PAGES: LightboxSource[] = [
  { type: "uri", uri: SAMPLE, contentSize: { width: 400, height: 300 } },
  { type: "failed" },
  { type: "too-large" },
];

host.on<string>("lightbox.toast", (message) => void toast.error(message));

function Demo() {
  const page = signal<number | null>(null);
  return (
    <View class="flex-1 bg-surface0 p-4">
      <Pressable onPress={() => page.set(0)} testID="open-lightbox">
        <Text class="text-foreground">Open lightbox</Text>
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
