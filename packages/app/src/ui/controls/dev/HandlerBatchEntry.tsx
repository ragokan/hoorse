// One effect that reads two signals, and four ways to write both of them (handler-batch.test.tsx): a plain View's press,
// a TextField's change, a Pressable's press, and a Pressable's press inside `batch`. The effect's runs are counted.
import { batch, effect, mount, signal, untracked, View } from "nsh";
import { TextField } from "../fields";
import { Pressable } from "../pressable";
import { UiText } from "../../text";

function Demo() {
  const a = signal(0);
  const b = signal(0);
  const runs = signal(0);
  effect(() => {
    a();
    b();
    untracked(() => runs.update((count) => count + 1));
  });
  const write = () => {
    a.update((n) => n + 1);
    b.update((n) => n + 1);
  };
  return (
    <View class="flex-1 gap-2 bg-surface0 p-4">
      <View testID="view" role="button" onPress={write}>
        <UiText>View</UiText>
      </View>
      <TextField testID="field" boxTestID="field-box" onChange={write} />
      <Pressable testID="pressable" onPress={write}>
        <UiText>Pressable</UiText>
      </Pressable>
      <Pressable testID="batched" onPress={() => batch(write)}>
        <UiText>Batched</UiText>
      </Pressable>
      <UiText>{"runs:" + runs()}</UiText>
    </View>
  );
}

mount(() => <Demo />);
