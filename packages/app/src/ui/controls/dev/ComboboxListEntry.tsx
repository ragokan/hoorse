// A combobox over a synthetic option list (combobox-list.test.tsx). Storage
// "@hoorse:dev/combobox-list-mode": a count ("300" default, "1", "3", "9", "40"), "footer3" / "footer40"
// (3 or 40 options and a footer), "action3" (3 options, the second with a trailing action button), "desc3" (3 options with descriptions), "anchored" (an anchored popup
// with only minWidth={240} and a row wider than that), "triggered-wide" (the triggered popup with
// only minWidth={240} and a long-path row wider than that), or "dialog3" / "dialog300"
// (the anchorless dialog picker, starts open). The host sends "combo.live" ({ status, without? }) to update the
// options while they show: each row's description and its leading mark take `status`, and `without` leaves the list.
import { computed, host, mount, signal, Storage, Text, View } from "nsh";
import { Button } from "../button";
import { IconButton } from "../icon-button";
import { type ComboboxOption, ComboboxPopover } from "../combobox-popover";

export const COMBOBOX_LIST_MODE_KEY = "@hoorse:dev/combobox-list-mode";
const mode = signal("300");
const acted = signal("none");
const live = signal<{ status: string; without?: string } | null>(null);
host.on<{ status: string; without?: string }>("combo.live", live.set);
void Storage.getItem(COMBOBOX_LIST_MODE_KEY).then((value) => {
  if (value) mode.set(value);
});

function Demo() {
  const open = signal(false);
  const chosen = signal("m1");
  const options = computed((): ComboboxOption[] => {
    const m = mode();
    if (m === "triggered-wide") {
      return [
        { value: "short", label: "short", description: "a" },
        { value: "long", label: "/very/long/directory/path/that/keeps/going/well/past/the/minimum", description: "canonical" },
      ];
    }
    if (m === "anchored") {
      return [
        { value: "short", label: "Build box", description: "buildbox.local:3737" },
        { value: "long", label: "A very long host name that keeps going", description: "buildbox.local:3737" },
      ];
    }
    const count = m === "action3" ? 3 : m.startsWith("dialog") ? Number(m.slice(6)) : m === "footer40" ? 40 : m === "footer3" || m === "desc3" ? 3 : Number(m);
    const update = live();
    return Array.from({ length: count }, (_, i) => ({
      value: `m${i + 1}`,
      label: `Model ${i + 1}`,
      description: update ? `${update.status} ${i + 1}` : m === "desc3" ? `Description ${i + 1}` : undefined,
      leading: update ? <Text testID={`combo-mark-m${i + 1}`}>{update.status.charAt(0)}</Text> : undefined,
      trailingAction:
        m === "action3" && i === 1 ? (
          <View class="flex-1 items-center justify-center">
            <IconButton icon="x" size="small" accessibilityLabel="Remove Model 2" testID="combo-action-m2" onPress={() => acted.set("m2")} />
          </View>
        ) : undefined,
    })).filter((option) => option.value !== update?.without);
  });
  const picker = (inDialog: boolean) => (
    <ComboboxPopover
      trigger={inDialog ? undefined : <Button variant="outline" testID="combo-trigger">Open picker</Button>}
      options={options()}
      value={options().find((option) => option.value === chosen())?.value}
      onSelect={chosen.set}
      open={inDialog ? true : open()}
      onOpenChange={open.set}
      searchPlaceholder="Search models"
      searchTestID="combo-list-search"
      optionTestID={(value) => `combo-option-${value}`}
      testID={inDialog ? "combo-list-dialog" : "combo-list-popup"}
      footer={mode().startsWith("footer") ? <Text class="px-3 py-2" testID="combo-footer">Footer text</Text> : undefined}
      minWidth={mode() === "triggered-wide" ? 240 : undefined}
    />
  );
  const anchored = () => (
    <ComboboxPopover
      anchor={{ origin: { x: 40, y: 200 }, size: { width: 120, height: 24 } }}
      open
      onOpenChange={() => {}}
      options={options()}
      value={chosen()}
      onSelect={chosen.set}
      searchable={false}
      minWidth={240}
      optionTestID={(value) => `combo-option-${value}`}
      testID="combo-list-anchored-popup"
    />
  );
  return (
    <View class="flex-1 bg-surface0 p-6">
      <If when={mode().startsWith("dialog")} else={<If when={mode() === "anchored"} else={picker(false)}>{anchored()}</If>}>{picker(true)}</If>
      <Text class="text-foreground" testID="combo-chosen">{`chosen ${chosen()}`}</Text>
      <Text class="text-foreground" testID="combo-acted">{`acted ${acted()}`}</Text>
    </View>
  );
}

mount(() => <Demo />);
