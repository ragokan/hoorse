// A QR code drawn with Views: one View per run of dark modules, so a code is a few dozen Views, not hundreds. Dark on white with a
// four-module quiet zone, whatever the theme: scanners expect it.
import { computed, View } from "nsh";
import { qrBars, qrModules } from "./qr";

const QUIET = 4;
/** A QR code is black on white in every theme (not app colors: a scanner needs the contrast). */
const DARK = "#000000";
const LIGHT = "#ffffff";

export function QrView(props: { text: string; size?: number; testID?: string }) {
  // Encoded once per text, not once per bar read.
  const modules = computed(() => qrModules(props.text));
  const bars = computed(() => qrBars(modules()));
  const size = () => props.size ?? 192;
  const unit = computed(() => size() / (modules().length + QUIET * 2));
  return (
    <View
      class="overflow-hidden rounded-lg"
      style={{ width: size(), height: size(), backgroundColor: LIGHT }}
      accessibilityLabel="Sign-in code as a QR code"
      testID={props.testID}
    >
      <Each of={bars()}>
        {(bar) => (
          <View
            style={{
              position: "absolute",
              left: (QUIET + bar().x) * unit(),
              top: (QUIET + bar().y) * unit(),
              width: bar().length * unit(),
              height: unit(),
              backgroundColor: DARK,
            }}
          />
        )}
      </Each>
    </View>
  );
}
