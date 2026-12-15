// Dev entry for the lightbox's wide-image safe-area fit (lightbox-safe-area.test.tsx): one 3:1 image.
import { mount, signal, Text, View } from "nsh";
import { Lightbox, type LightboxSource } from "../lightbox";
import { Pressable } from "../pressable";

const WIDE = `data:image/svg+xml;utf8,${encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="400"><rect width="1200" height="400" fill="#0f766e"/></svg>',
)}`;
const SOURCE: LightboxSource = { type: "uri", uri: WIDE, contentSize: { width: 1200, height: 400 } };

function Demo() {
  const open = signal(false);
  return (
    <View class="flex-1 bg-surface0 p-4">
      <Pressable onPress={() => open.set(true)} testID="open-wide-lightbox">
        <Text class="text-foreground">Open wide lightbox</Text>
      </Pressable>
      <Lightbox source={open() ? SOURCE : null} onClose={() => open.set(false)} />
    </View>
  );
}
mount(() => <Demo />);
