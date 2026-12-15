// A slot filled by a component whose lazy children read a signal: a context provider around a view and
// a sheet that shows while `open` holds (the sidebar's Rename sheet). The component counts its runs, so
// src/app/slot-outlet.test.tsx sees whether opening the sheet ran it again.
import { context, mount, signal, Text, untracked, View } from "nsh";
import { Button } from "../../ui";
import { createSlot } from "../layout/slots";

const Probe = createSlot("probe");
const open = signal(false);
const runs = signal(0);
const Ctx = context(0);

Probe.register(() => {
  runs.set(untracked(runs) + 1);
  const typed = signal("");
  return (
    <Ctx.Provider value={1}>
      <View testID="slot-content">
        <Text>{`typed:${typed()}`}</Text>
        <Button testID="type" onPress={() => typed.set(`${untracked(typed)}x`)}>
          Type
        </Button>
      </View>
      {open() ? <Text testID="sheet">Sheet</Text> : null}
    </Ctx.Provider>
  );
});

mount(() => (
  <View class="flex-1 gap-2 p-4">
    <Text>{`runs:${runs()}`}</Text>
    <Button testID="toggle" onPress={() => open.set(!untracked(open))}>
      Toggle
    </Button>
    <Probe.Outlet />
  </View>
));