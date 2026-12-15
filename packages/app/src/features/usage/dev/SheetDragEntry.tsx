// Dev entry for the sheet-drag regression (modal.device.test.tsx): a Dialog-like BottomSheet at 65 % / 90 %
// holding a long, gap-free list, with a probe view whose onLayout count the test reads to see JS-driven layout.
import { mount, signal, Text, View } from "nsh";
import { BottomSheet, BottomSheetScroll, SHEET_BACKDROP_OPACITY } from "../../../ui";

const open = signal(true);
const layouts = signal(0);

mount(() => (
  <View class="flex-1 bg-surface0" testID="probe-root">
    {/* Read with app.texts(): a JS layout update of the sheet's frame is a layout update of the probe view. */}
    <Text testID="probe-layouts">{`layouts:${layouts()}`}</Text>
    <BottomSheet
      open={open()}
      onClose={() => open.set(false)}
      snapPoints={["65%", "90%"]}
      backdropOpacity={SHEET_BACKDROP_OPACITY}
      accessibilityLabel="Drag probe"
      padBottom={false}
      testID="probe-sheet"
    >
      <View class="min-h-0 flex-1" testID="probe-frame" onLayout={() => layouts.set(layouts() + 1)}>
        <BottomSheetScroll fill contentClass="gap-0">
          {Array.from({ length: 40 }, (_, index) => (
            <View class="h-[48px] w-full shrink-0 bg-surface1" testID={`probe-row-${index}`} />
          ))}
        </BottomSheetScroll>
      </View>
    </BottomSheet>
  </View>
));
