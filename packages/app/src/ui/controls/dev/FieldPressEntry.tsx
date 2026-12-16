// The shared text fields and the search field, each in a fixed slot (field-press.test.tsx). Each box has a testID; a
// press on the box focuses its input, and the input's typed text is read back as `<name>:<value>`.
import { mount, signal, View } from "nsh";
import { SearchField, TextField } from "../fields";
import { Pressable } from "../pressable";
import { UiText } from "../../text";

const SLOT = "h-[100px] w-[320px] justify-center";

function Demo() {
  const field = signal("");
  const fieldXs = signal("");
  const fieldSm = signal("");
  const settings = signal("");
  const sheet = signal("");
  const search = signal("");
  return (
    <View class="flex-1 gap-2 bg-surface0 p-4">
      <View testID="slot-field" class={SLOT}>
        <TextField boxTestID="box-field" testID="input-field" placeholder="Field" onChange={(v) => field.set(v)} />
      </View>
      <View testID="slot-field-xs" class={SLOT}>
        <TextField boxTestID="box-field-xs" testID="input-field-xs" size="xs" placeholder="Field xs" onChange={(v) => fieldXs.set(v)} />
      </View>
      <View testID="slot-field-sm" class={SLOT}>
        <TextField boxTestID="box-field-sm" testID="input-field-sm" size="sm" placeholder="Field sm" onChange={(v) => fieldSm.set(v)} />
      </View>
      <View testID="slot-settings" class={SLOT}>
        <TextField boxTestID="box-settings" testID="input-settings" chrome="settings" placeholder="Settings" onChange={(v) => settings.set(v)} />
      </View>
      <View testID="slot-sheet" class={SLOT}>
        <TextField boxTestID="box-sheet" testID="input-sheet" chrome="sheet" placeholder="Sheet" onChange={(v) => sheet.set(v)} />
      </View>
      <View testID="slot-search" class={SLOT}>
        <SearchField boxTestID="box-search" testID="input-search" value={search()} onChange={(v) => search.set(v)} placeholder="Search" clearTestID="clear-search" />
      </View>
      <Pressable testID="neutral" onPress={() => {}}>
        <UiText>Neutral</UiText>
      </Pressable>
      <UiText>{"field:" + field()}</UiText>
      <UiText>{"field-xs:" + fieldXs()}</UiText>
      <UiText>{"field-sm:" + fieldSm()}</UiText>
      <UiText>{"settings:" + settings()}</UiText>
      <UiText>{"sheet:" + sheet()}</UiText>
      <UiText>{"search:" + search()}</UiText>
    </View>
  );
}

mount(() => <Demo />);
