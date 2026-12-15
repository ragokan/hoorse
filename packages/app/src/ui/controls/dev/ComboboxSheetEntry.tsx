// Dev entry for the compact combobox picker's sheet (combobox-sheet.device.test.tsx): a titled picker at 60 % / 90 %
// with many rows, the last one marked, and a footer row, the shape of the new-session Project picker.
import { cleanup, host, mount, safeArea, signal, Text, View, windowSize, type ScrollRef } from "nsh";
import { ComboboxPopover } from "../combobox-popover";
import { UiText } from "../../text";

const open = signal(true);
const LAST = 23;
const options = Array.from({ length: 24 }, (_, index) => ({
  value: `option-${index}`,
  label: `Option ${index + 1}`,
  trailing: index === LAST ? <View testID="probe-last-marker" style={{ width: 12, height: 12, backgroundColor: "#ff00ff" }} /> : undefined,
}));
let rows: ScrollRef | undefined;
cleanup(host.on("probe:scroll-end", () => rows?.scrollTo({ y: 100_000, animated: false })));

mount(() => (
  <View class="flex-1 bg-surface0" testID="probe-root">
    <Text testID="probe-insets">{`${windowSize().width}x${windowSize().height}/${safeArea().bottom}`}</Text>
    <ComboboxPopover
      open={open()}
      onOpenChange={(next) => open.set(next)}
      title="Project"
      options={options}
      onSelect={() => open.set(false)}
      touchRows
      optionTestID={(value) => `probe-${value}`}
      scrollRef={(node) => (rows = node)}
      footer={
        <View class="h-[44px] flex-row items-center justify-end px-3" testID="probe-footer">
          <UiText size="base" testID="probe-footer-label">Add project</UiText>
        </View>
      }
      testID="probe-picker"
    />
  </View>
));
