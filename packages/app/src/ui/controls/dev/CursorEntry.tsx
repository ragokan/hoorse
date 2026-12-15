// What shows the pointing hand (cursor.test.tsx, scripts/check-cursors.mjs): the clickable controls of src/ui, each
// enabled and disabled, with test ids the --trace output carries.
import { mount, signal, View } from "nsh";
import { Button } from "../button";
import { Switch } from "../toggles";
import { DiscButton } from "../disc-button";
import { Dialog } from "../dialog";
import { SearchField } from "../fields";
import { IconButton } from "../icon-button";
import { Menu, MenuItem, Submenu } from "../menu";
import { PanelDialog, PanelDialogPanel } from "../panel-dialog";
import { Pressable } from "../pressable";
import { RadioGroup, RadioOption } from "../radio";
import { SegmentedControl } from "../segmented";
import { DropdownTrigger, Select } from "../select";
import { Tabs } from "../tabs";
import { UiText } from "../../text";

function Demo() {
  const seg = signal("a");
  const tab = signal("t1");
  const query = signal("x");
  const checked = signal(false);
  const radio = signal("r1");
  const menuOpen = signal(false);
  const selectOpen = signal(false);
  const dialogOpen = signal(false);
  const panelOpen = signal(false);
  return (
    <View class="flex-1 gap-2 bg-surface0 p-4">
      <View class="flex-row gap-2">
        <Pressable testID="pressable" onPress={() => {}}><UiText>Pressable</UiText></Pressable>
        <Pressable testID="pressable-disabled" disabled onPress={() => {}}><UiText>Pressable off</UiText></Pressable>
        <Button testID="button" onPress={() => {}}>Button</Button>
        <Button testID="button-disabled" disabled onPress={() => {}}>Button off</Button>
        <Button testID="button-loading" loading onPress={() => {}}>Loading</Button>
        <IconButton testID="icon-button" icon="x" accessibilityLabel="Icon" onPress={() => {}} />
        <IconButton testID="icon-button-disabled" icon="x" disabled accessibilityLabel="Icon off" onPress={() => {}} />
        <DiscButton testID="disc" icon="arrow-up" accessibilityLabel="Send" onPress={() => {}} />
        <DiscButton testID="disc-disabled" icon="arrow-up" disabled accessibilityLabel="Send off" onPress={() => {}} />
      </View>
      <SegmentedControl
        testID="segmented"
        value={seg()}
        onChange={(v) => seg.set(v)}
        options={[{ value: "a", label: "A", testID: "segment-a" }, { value: "b", label: "B", testID: "segment-b" }, { value: "c", label: "C", disabled: true, testID: "segment-c-disabled" }]}
      />
      <Tabs
        selected={tab()}
        onSelect={(id) => tab.set(id)}
        onClose={() => {}}
        tabs={[{ id: "t1", label: "One", closable: true, testID: "tab-one" }, { id: "t2", label: "Two", testID: "tab-two" }]}
      />
      <View class="flex-row items-center gap-3">
        <Switch testID="switch" checked={checked()} onChange={(v) => checked.set(v)} accessibilityLabel="Switch" />
        <Switch testID="switch-disabled" disabled checked={false} accessibilityLabel="Switch off" />
      </View>
      <RadioGroup accessibilityLabel="Radios">
        <RadioOption testID="radio" checked={radio() === "r1"} onSelect={() => radio.set("r1")}><UiText>One</UiText></RadioOption>
        <RadioOption testID="radio-disabled" disabled checked={false}><UiText>Two</UiText></RadioOption>
      </RadioGroup>
      <SearchField testID="search" value={query()} onChange={(v) => query.set(v)} clearTestID="search-clear" placeholder="Search" />
      <View class="flex-row gap-2">
        <Menu
          open={menuOpen()}
          onOpenChange={(o) => menuOpen.set(o)}
          trigger={<Pressable testID="menu-trigger"><UiText>Menu</UiText></Pressable>}
        >
          <MenuItem label="Item" testID="menu-item" />
          <MenuItem label="Item off" disabled testID="menu-item-disabled" />
          <Submenu label="More" testID="submenu"><MenuItem label="Inner" testID="submenu-item" /></Submenu>
        </Menu>
        <Select
          open={selectOpen()}
          onOpenChange={(o) => selectOpen.set(o)}
          accessibilityLabel="Select"
          value="a"
          onChange={() => {}}
          trigger={<DropdownTrigger label="Select" />}
          testID="select"
          optionTestID={(v) => `select-option-${v}`}
          options={[{ value: "a", label: "Alpha" }, { value: "b", label: "Beta", disabled: true }]}
        />
        <Button testID="open-dialog" onPress={() => dialogOpen.set(true)}>Dialog</Button>
        <Button testID="open-panel" onPress={() => panelOpen.set(true)}>Panel</Button>
      </View>
      <Dialog open={dialogOpen()} title="Dialog" testID="dialog" onClose={() => dialogOpen.set(false)}>
        <UiText>Body</UiText>
      </Dialog>
      <PanelDialog open={panelOpen()} accessibilityLabel="Panel" backdropTestID="panel-backdrop" onClose={() => panelOpen.set(false)}>
        <PanelDialogPanel testID="panel">
          <UiText>Panel</UiText>
        </PanelDialogPanel>
      </PanelDialog>
    </View>
  );
}

mount(() => <Demo />);
