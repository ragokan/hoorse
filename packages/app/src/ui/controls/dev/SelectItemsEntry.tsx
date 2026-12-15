// Dev entry for select-items.test.tsx: a Select over 300 options. Each option object counts its property reads, and
// the entry shows the running count after each choice, so the test can tell how much work the wrapper does per
// open and choice (N49 measurement).
import { mount, signal, Text, View } from "nsh";
import { AppearanceProvider } from "../../appearance/provider";
import { Select, type SelectOption } from "../select";

let reads = 0;

function countedOption(index: number): SelectOption {
  const value = `option-${index}`;
  const label = `Option ${index}`;
  return {
    get value() {
      reads++;
      return value;
    },
    get label() {
      reads++;
      return label;
    },
    get disabled() {
      reads++;
      return undefined;
    },
    get group() {
      reads++;
      return undefined;
    },
    get description() {
      reads++;
      return undefined;
    },
  };
}

const OPTIONS = Array.from({ length: 300 }, (_, index) => countedOption(index));

function Demo() {
  const value = signal<string | null>("option-0");
  const shown = signal(0);
  return (
    <View class="flex-1 bg-surface0 p-6">
      <Select
        options={OPTIONS}
        value={value()}
        onChange={(next) => {
          value.set(next);
          shown.set(reads);
        }}
        accessibilityLabel="Option"
        testID="items-select"
        optionTestID={(item) => `items-option-${item}`}
      />
      <Text testID="items-reads">{`reads ${shown()}`}</Text>
    </View>
  );
}

mount(() => (
  <AppearanceProvider>
    <Demo />
  </AppearanceProvider>
));
