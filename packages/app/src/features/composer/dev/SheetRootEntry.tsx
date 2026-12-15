// Harness for sheet-root.device.test.tsx: an app BottomSheet mounted where its parent's flow would carry an
// insetless sheet root off x 0 (after a sibling in a row, in a padded column, in a horizontal Scroll, in a
// clipped row). Each must still cover the whole window. A press on the screen counts in "sheet-root-taps".
import { mount, Scroll, signal, Text, View } from "nsh";
import { BottomSheet, Button, SHEET_BACKDROP_OPACITY } from "../../../ui";

const active = signal<string | null>(null);
const taps = signal(0);

function Sheet(props: { name: string }) {
  return (
    <BottomSheet open={active() === props.name} onClose={() => active.set(null)} snapPoints={["40%"]} backdropOpacity={SHEET_BACKDROP_OPACITY} testID={`panel-${props.name}`}>
      <View class="flex-1 justify-center px-4">
        <Button testID={`close-${props.name}`} variant="outline" onPress={() => active.set(null)}>
          Close
        </Button>
      </View>
    </BottomSheet>
  );
}

function Trigger(props: { name: string }) {
  return (
    <Button testID={`open-${props.name}`} variant="outline" onPress={() => active.set(props.name)}>
      {props.name}
    </Button>
  );
}

mount(() => (
  <View testID="sheet-root-screen" class="flex-1 gap-2 bg-surface0 px-4 pt-12" onPress={() => taps.update((count) => count + 1)}>
    <Text testID="sheet-root-taps">{taps()}</Text>
    <View>
      <Trigger name="column" />
      <Sheet name="column" />
    </View>
    <View class="flex-row items-center">
      <View class="w-10 shrink-0" />
      <Trigger name="row" />
      <Sheet name="row" />
    </View>
    <Scroll horizontal class="grow-0" contentClass="flex-row items-center">
      <View class="w-24 shrink-0" />
      <Trigger name="scroll" />
      <Sheet name="scroll" />
      <View class="w-24 shrink-0" />
    </Scroll>
    <View class="flex-row items-center overflow-hidden">
      <View class="w-10 shrink-0" />
      <Trigger name="clipped" />
      <Sheet name="clipped" />
      <View class="w-[600px] shrink-0" />
    </View>
  </View>
));
