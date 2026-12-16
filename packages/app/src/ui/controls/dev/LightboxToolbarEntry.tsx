// Dev entry for the image viewer toolbar frames and real-platform sizes (lightbox-toolbar.screens.test.tsx):
// a gallery of two fixture images with Save, opened on the second page so Previous, Save and Close sit beside
// the zoom controls.
import { mount, platform, signal, Storage, Text, View } from "nsh";
import { type LightboxSource, Lightbox } from "../lightbox";
import { Pressable } from "../pressable";

const gradient = (from: string, to: string, accent: string) =>
  `data:image/svg+xml,${encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="400"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${from}"/><stop offset="1" stop-color="${to}"/></linearGradient></defs><rect width="640" height="400" fill="url(#g)"/><circle cx="470" cy="120" r="58" fill="${accent}" opacity=".9"/><path d="M0 330 L170 190 L300 300 L430 210 L640 330 L640 400 L0 400 Z" fill="#0f172a" opacity=".55"/></svg>`,
  )}`;

const IMAGES: LightboxSource[] = [
  { type: "uri", uri: gradient("#1d4ed8", "#7c3aed", "#fbbf24"), contentSize: { width: 640, height: 400 } },
  { type: "uri", uri: gradient("#0f766e", "#0f172a", "#fb7185"), contentSize: { width: 640, height: 400 } },
];

// The platform it runs on, for lightbox-toolbar.screens.test.tsx's output folder (a test cannot read it).
void Storage.setItem("harness.platform", platform.os);

function Demo() {
  const page = signal<number | null>(null);
  return (
    <View class="flex-1 bg-surface0 p-4">
      <Pressable onPress={() => page.set(1)} testID="open-lightbox-toolbar">
        <Text class="text-foreground">Open lightbox</Text>
      </Pressable>
      <Lightbox
        source={page() === null ? null : IMAGES[page() ?? 0]}
        onClose={() => page.set(null)}
        gallery={{
          index: page() ?? 0,
          count: IMAGES.length,
          onNavigate: (direction) => page.set(Math.min(IMAGES.length - 1, Math.max(0, (page() ?? 0) + direction))),
          onSave: () => undefined,
        }}
      />
    </View>
  );
}

mount(() => <Demo />);
