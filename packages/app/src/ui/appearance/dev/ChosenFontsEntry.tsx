// Launch registration probe for font-choices.test.tsx: awaits the chosen bundled fonts before the root mounts,
// then shows the registered families and sample UI/code text in the chosen faces.
import { mount, Text, View } from "nsh";
import { bundledFontRegistry } from "../bundled-fonts";
import { AppearanceProvider, appearanceSettings, codeFontOptions, codeFontStyle, prepareBundledFonts, uiFontOptions } from "../index";
import { selectedBundledFontIds } from "../store";

await prepareBundledFonts();

function Page() {
  // Sorted by id: the registry's key order is the order the registrations finished in (a race).
  const registry = Object.entries(bundledFontRegistry())
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([id, family]) => `${id}=${family}`)
    .join(",");
  return (
    <View class="flex-1 gap-2 bg-surface0 p-6">
      <Text testID="chosen-registry">{registry || "none"}</Text>
      <Text testID="chosen-options">
        {`ui=${uiFontOptions().map((o) => o.id).join(",")} code=${codeFontOptions().map((o) => o.id).join(",")}`}
      </Text>
      <Text testID="chosen-selected">{`selected=${selectedBundledFontIds(appearanceSettings()).join(",")}`}</Text>
      <Text testID="chosen-ui-sample" class="font-sans text-foreground">
        The quick brown fox
      </Text>
      <Text testID="chosen-code-sample" class="font-mono text-foreground" style={codeFontStyle()}>
        const value = 1;
      </Text>
    </View>
  );
}

mount(() => (
  <AppearanceProvider>
    <Page />
  </AppearanceProvider>
));
