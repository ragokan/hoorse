// Fixture for src/app/platform/form-factor.test.tsx: an effect that reads isCompact() and counts its runs, so the
// test can resize the window and tell a change of class from a plain width step.
import { effect, mount, signal, Text, untracked, View } from "nsh";
import { isCompact } from "../platform/form-factor";

const runs = signal(0);

function Probe() {
  effect(() => {
    isCompact();
    untracked(() => runs.set(runs() + 1));
  });
  return (
    <View testID="form-factor">
      <Text>{`runs:${runs()}`}</Text>
      <Text>{`compact:${isCompact()}`}</Text>
    </View>
  );
}

mount(() => <Probe />);
