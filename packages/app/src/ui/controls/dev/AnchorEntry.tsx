// Anchored popups at fixed places (anchored-popup.test.tsx): a combobox kept above a view anchor (`flip={false}`),
// one against the same view left to flip, and a popover against a box.
import { mount, signal, Text, View, type ViewRef } from "nsh";
import { ComboboxPopover, type ComboboxOption } from "../combobox-popover";
import { Popover } from "../popover";
import { Pressable } from "../pressable";

const OPTIONS: ComboboxOption[] = Array.from({ length: 20 }, (_, i) => ({ value: `o${i + 1}`, label: `Option ${i + 1}` }));
const BOX = { origin: { x: 500, y: 100 }, size: { width: 100, height: 30 } };

function Demo() {
  const keep = signal(false);
  const flips = signal(false);
  const box = signal(false);
  const request = signal<ViewRef | undefined>();
  const chosen = signal("none");
  let anchor: ViewRef | undefined;
  let keyedOpenReads = 0;
  const keyedOpen = () => {
    // Bound a render loop so the test fails before QuickJS's execution budget expires.
    if (++keyedOpenReads > 20) throw new Error("Keyed combobox kept recreating its open branch");
    return true;
  };
  return (
    <View class="flex-1 bg-surface0">
      <Pressable
        ref={(node) => {
          anchor = node;
        }}
        onPress={() => keep.set(!keep())}
        class="absolute rounded-(--radius-small) border border-border bg-surface1 px-3 py-1.5"
        style={{ left: 40, top: 200, width: 120, height: 24 }}
        accessibilityLabel="Hosts"
        testID="anchor-a"
      >
        <Text class="text-foreground">Hosts</Text>
      </Pressable>
      <View class="absolute gap-2" style={{ left: 300, top: 400 }}>
        <Pressable onPress={() => flips.set(true)} testID="open-flipping">
          <Text class="text-foreground">Open flipping</Text>
        </Pressable>
        <Pressable
          onPress={() => {
            keyedOpenReads = 0;
            request.set(anchor);
          }}
          testID="open-keyed-popup"
        >
          <Text class="text-foreground">Open keyed picker</Text>
        </Pressable>
        <Pressable onPress={() => {}} testID="outside">
          <Text class="text-foreground">Elsewhere</Text>
        </Pressable>
        <Pressable onPress={() => box.set(true)} testID="open-box">
          <Text class="text-foreground">Open box popover</Text>
        </Pressable>
        <Text class="text-foreground" testID="anchored-state">{`kept ${keep() ? "open" : "closed"} · flipping ${flips() ? "open" : "closed"} · box ${box() ? "open" : "closed"} · chose ${chosen()}`}</Text>
      </View>
      <ComboboxPopover
        anchor={anchor!}
        open={keep()}
        onOpenChange={keep.set}
        options={OPTIONS}
        onSelect={chosen.set}
        searchPlaceholder="Search hosts"
        searchTestID="kept-search"
        placement="top"
        align="start"
        flip={false}
        offset={5}
        margin={16}
        minWidth={240}
        testID="kept-popup"
      />
      <ComboboxPopover
        anchor={anchor!}
        open={flips()}
        onOpenChange={flips.set}
        options={OPTIONS}
        onSelect={chosen.set}
        searchable={false}
        placement="top"
        align="start"
        offset={5}
        margin={16}
        minWidth={240}
        testID="flipping-popup"
      />
      <Popover anchor={BOX} open={box()} onOpenChange={box.set} placement="bottom" align="start" class="p-3" testID="box-popup">
        <Text class="text-foreground">Against a box</Text>
      </Popover>
      <If when={request()}>
        <Each of={[request()!]} key={(view) => view}>
          {(view) => (
            <ComboboxPopover
              anchor={view()}
              open={keyedOpen()}
              onOpenChange={(next) => {
                if (!next) request.set(undefined);
              }}
              options={OPTIONS}
              onSelect={chosen.set}
              searchable={false}
              testID="keyed-popup"
              optionTestID={(value) => `keyed-option-${value}`}
            />
          )}
        </Each>
      </If>
    </View>
  );
}

mount(() => <Demo />);
