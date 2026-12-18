// Dev entry for bottom-sheet.test.tsx: a snap-point BottomSheet whose body is a probe filling the frame. Host events
// "sheet.footer" (boolean) and "sheet.pad" (boolean) give it a footer and set padBottom.
import { host, mount, signal, Text, View } from "nsh";
import { BottomSheet } from "../bottom-sheet";

const footer = signal(false);
const pad = signal(true);
host.on<boolean>("sheet.footer", (on) => footer.set(on));
host.on<boolean>("sheet.pad", (on) => pad.set(on));

mount(() => (
  <View class="flex-1 bg-surface0">
    <BottomSheet
      open
      onClose={() => {}}
      snapPoints={["65%"]}
      accessibilityLabel="Padding probe"
      padBottom={pad()}
      footer={footer() ? <Text testID="pad-footer">Footer</Text> : undefined}
      testID="pad-sheet"
    >
      <View class="min-h-0 flex-1" testID="pad-body" />
    </BottomSheet>
  </View>
));
