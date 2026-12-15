// The mobile side of src/ui on one page (src/ui/mobile): touch sizing, the compact Dialog sheet, the picker and
// menu sheets, a bare BottomSheet and the native-only rules (HoverCard). It is a gallery section on the Mac,
// pointer-sized, and the whole screen of mobile-entry.tsx on phones and tablets.
import { keyboardFrame, platform, safeArea, Scroll, signal, View, windowSize } from "nsh";
import { isCompact } from "../../app/platform/form-factor";
import { Button } from "../controls/button";
import { ComboboxPopover, type ComboboxOption } from "../controls/combobox-popover";
import { Dialog } from "../controls/dialog";
import { DiscButton } from "../controls/disc-button";
import { IconButton, IconButtonChromeProvider } from "../controls/icon-button";
import { Menu, MenuItem } from "../controls/menu";
import { formatShortcut, Kbd } from "../controls/kbd";
import { HostFilter } from "../controls/host-filter";
import { HoverCard, Popover } from "../controls/popover";
import { RenameDialog } from "../controls/rename-dialog";
import { Select } from "../controls/select";
import { BottomSheet, BottomSheetScroll, SHEET_BACKDROP_OPACITY } from "../mobile/bottom-sheet";
import { controlSizing, layoutClass } from "../mobile/sizing";
import { UiText } from "../text";
import { Caption, Row, Section } from "./parts";

const OPTIONS: ComboboxOption[] = Array.from({ length: 14 }, (_, i) => ({ value: `opt-${i}`, label: `Option ${i + 1}` }));


const YIELD_HOSTS = [{ id: "studio", name: "The studio's build machine", link: { status: () => "online" as const } }];
/** The touch DiscButton with send-contact.ts's hold: the caller keeps `held` from `onContact`, as the composer's Send. */
function TouchDiscDemo() {
  const held = signal(false);
  const disabled = signal(false);
  const presses = signal(0);
  const longPresses = signal(0);
  return (
    <Row>
      <DiscButton
        sizing="touch"
        accessibilityLabel="Send"
        accessibilityHint="Long press to queue"
        disabled={disabled()}
        held={held()}
        testID="m-disc"
        onPress={() => presses.set(presses() + 1)}
        onLongPress={() => longPresses.set(longPresses() + 1)}
        onContact={(down) => held.set(down)}
      />
      <DiscButton sizing="touch" tone="stop" accessibilityLabel="Stop agent" testID="m-disc-stop" />
      <Button size="sm" testID="m-disc-toggle" onPress={() => disabled.set(!disabled())}>
        {disabled() ? "Enable" : "Disable"}
      </Button>
      <Caption testID="m-disc-state">{`presses:${presses()} long:${longPresses()} held:${held() ? "yes" : "no"} disabled:${disabled() ? "yes" : "no"}`}</Caption>
    </Row>
  );
}

export function MobilePage() {
  const dialog = signal(false);
  const fit = signal(false);
  const sheet = signal(false);
  const choice = signal<string | null>(null);
  const yielding = signal(false);
  const renaming = signal(false);
  const name = signal("Explain the event bus");
  const color = signal<string | null>(null);
  return (
    <>
      <Section title="Sizing">
        <Caption testID="m-sizing">{`sizing:${controlSizing()} compact:${isCompact()}`}</Caption>
        <Caption testID="m-os">{`os:${platform.os} win:${windowSize().width}x${windowSize().height} safe:${safeArea().top}/${safeArea().bottom}`}</Caption>
        <Caption testID="m-kb">{`kb:${Math.round(keyboardFrame().height)}`}</Caption>
        <Row>
          <Caption testID="m-shortcut">{`shortcut:${formatShortcut(["mod", "shift", "k"])}`}</Caption>
          <View testID="m-kbd-slot" class="flex-row">
            <Kbd keys={["mod", "k"]} />
          </View>
        </Row>
        <Row>
          <IconButton icon="settings" accessibilityLabel="Large" testID="m-icon-large" />
          <IconButton icon="settings" size="small" accessibilityLabel="Small" testID="m-icon-small" />
          <IconButtonChromeProvider value="header-island">
            <IconButton icon="settings" size="small" accessibilityLabel="Island" testID="m-icon-island" />
          </IconButtonChromeProvider>
          <View testID="m-layout-box" class={`w-6 bg-surface2 ${layoutClass("h", { xs: 44, md: 26 })}`} />
          <View testID="m-negative-box" class="h-4 w-4 bg-surface3 mr-[-2px]" />
          <View testID="m-after-negative" class="h-4 w-4 bg-surface3" />
        </Row>
        <TouchDiscDemo />
      </Section>
      <Section title="Sheets">
        <Row>
          <Button variant="outline" size="sm" testID="m-dialog-open" onPress={() => dialog.set(true)}>
            Dialog
          </Button>
          <Button variant="outline" size="sm" testID="m-fit-open" onPress={() => fit.set(true)}>
            Fitted dialog
          </Button>
          <Button variant="outline" size="sm" testID="m-sheet-open" onPress={() => sheet.set(true)}>
            Bottom sheet
          </Button>
          <Button variant="outline" size="sm" testID="m-yield-open" onPress={() => yielding.set(true)}>
            Yielding header
          </Button>
          <Button variant="outline" size="sm" testID="m-rename-open" onPress={() => renaming.set(true)}>
            Rename
          </Button>
        </Row>
        <Caption testID="m-name">{`name:${name()}`}</Caption>
        <Row>
          {/* a titled SelectField, a sheet titled "Color" on a phone. */}
          <Select
            options={[
              { value: "violet", label: "Violet" },
              { value: "amber", label: "Amber" },
              { value: "teal", label: "Teal", disabled: true },
            ]}
            value={color()}
            onChange={color.set}
            placeholder="Default"
            accessibilityLabel="Color"
            title="Color"
            testID="m-select"
            optionTestID={(value) => `m-select-option-${value}`}
          />
        </Row>
        <Caption testID="m-color">{`color:${color() ?? "none"}`}</Caption>
        <Row>
          <ComboboxPopover
            trigger={
              <Button variant="outline" size="sm" testID="m-combo-trigger">
                {choice() ?? "Pick one"}
              </Button>
            }
            title="Pick one"
            options={OPTIONS}
            value={choice()}
            onSelect={(value) => choice.set(value)}
            optionTestID={(value) => `m-combo-${value}`}
            searchTestID="m-combo-search"
            testID="m-combo"
          />
          <Popover
            trigger={<Button variant="outline" size="sm" testID="m-popover-trigger">Settings</Button>}
            align="end"
            class="w-[340px] py-1"
            compactMode="sheet"
            sheetTitle="Settings"
            testID="m-popover"
          >
            <View testID="m-popover-body" class="px-3 py-2">
              <UiText size="base">Popover content</UiText>
            </View>
          </Popover>
          <Menu trigger={<Button variant="outline" size="sm" testID="m-menu-trigger">Menu</Button>} sheetTitle="Session actions" testID="m-menu" compactMode="sheet" contentTestID="m-menu-content">
            <MenuItem label="Rename" icon="pencil" testID="m-menu-rename" />
            <MenuItem label="Delete" icon="trash" destructive testID="m-menu-delete" />
          </Menu>
          <HoverCard trigger={<View testID="m-hover-trigger" class="rounded-md bg-surface2 px-2 py-1"><UiText size="sm">Hover</UiText></View>} testID="m-hover">
            <View testID="m-hover-card" class="p-3">
              <UiText size="sm">Card</UiText>
            </View>
          </HoverCard>
        </Row>
        <Caption testID="m-choice">{`choice:${choice() ?? "none"}`}</Caption>
      </Section>
      <Dialog
        open={dialog()}
        onClose={() => dialog.set(false)}
        title="Sheet dialog"
        subtitle="Snap points 65 % and 90 %"
        testID="m-dialog"
        footer={
          <Button variant="default" size="sm" testID="m-dialog-done" onPress={() => dialog.set(false)}>
            Done
          </Button>
        }
        footerAlign="end"
      >
        {Array.from({ length: 24 }, (_, i) => (
          <UiText size="base">{`Line ${i + 1}`}</UiText>
        ))}
      </Dialog>
      <Dialog
        open={yielding()}
        onClose={() => yielding.set(false)}
        title="Usage"
        actionsYieldToTitle
        testID="m-yield"
        actions={
          <>
            {/* usage/usage-modal.tsx: the host filter, its name bounded on compact. */}
            <HostFilter
              hosts={YIELD_HOSTS}
              label={(host) => host.name}
              selectedHost="studio"
              onSelectHost={() => {}}
              includeAllHost={false}
              compact={isCompact()}
              triggerTestID="m-yield-filter"
            />
            <IconButton icon="settings" accessibilityLabel="One" />
            <IconButton icon="settings" accessibilityLabel="Two" />
            <IconButton icon="settings" accessibilityLabel="Three" />
          </>
        }
      >
        <UiText size="base">Body</UiText>
      </Dialog>
      <RenameDialog
        open={renaming()}
        title="Rename session"
        initialValue={name()}
        placeholder="Untitled session"
        onClose={() => renaming.set(false)}
        onSubmit={(value) => name.set(value.trim())}
        testID="m-rename"
      />
      <Dialog open={fit()} onClose={() => fit.set(false)} title="Fitted" fitContent testID="m-fit">
        <UiText size="base">A short body: the sheet is as tall as its content.</UiText>
      </Dialog>
      <BottomSheet open={sheet()} onClose={() => sheet.set(false)} snapPoints={["40%", "80%"]} backdropOpacity={SHEET_BACKDROP_OPACITY} accessibilityLabel="Bottom sheet" testID="m-sheet">
        <BottomSheetScroll fill contentClass="gap-2 p-4">
          {Array.from({ length: 30 }, (_, i) => (
            <UiText size="base">{`Row ${i + 1}`}</UiText>
          ))}
        </BottomSheetScroll>
      </BottomSheet>
    </>
  );
}

/** The page as a whole screen, below the status bar (mobile-entry.tsx). */
export function MobileGallery() {
  return (
    <Scroll class="flex-1 bg-surface0" contentClass="gap-6 px-4 pb-8" contentStyle={{ paddingTop: safeArea().top + 16 }}>
      <View testID="page-mobile" class="gap-6">
        <MobilePage />
      </View>
    </Scroll>
  );
}